package realdevice

import (
	"crypto/aes"
	"crypto/pbkdf2"
	"crypto/sha1"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/binary"
	"errors"
	"fmt"
)

// A backup protected by password carries a "keybag": the keys that encrypt
// its files, each wrapped with a key derived from the password. Unwrapping
// one of them is how we find out, without the phone, whether a password opens
// the backup. The layout is the one iTunes and Finder write (tag, 4-byte
// length, value) and has been stable since iOS 10.2.

type keybag struct {
	salt, dpsl []byte
	iter, dpic int
	// wrapped holds the class keys that are wrapped with the password key.
	wrapped [][]byte
}

const wrapPasscode = 2

func parseKeybag(data []byte) (keybag, error) {
	var kb keybag
	wrapFlags, inClass := 0, false
	for len(data) >= 8 {
		tag := string(data[:4])
		n := int(binary.BigEndian.Uint32(data[4:8]))
		if n > len(data)-8 {
			return keybag{}, fmt.Errorf("keybag entry %q overruns the data", tag)
		}
		value := data[8 : 8+n]
		data = data[8+n:]
		number := func() int {
			if len(value) != 4 {
				return 0
			}
			return int(binary.BigEndian.Uint32(value))
		}
		switch tag {
		case "UUID":
			// The first UUID is the keybag's own; each later one starts a class key.
			inClass = kb.salt != nil
		case "SALT":
			kb.salt = value
		case "ITER":
			kb.iter = number()
		case "DPSL":
			kb.dpsl = value
		case "DPIC":
			kb.dpic = number()
		case "WRAP":
			if inClass {
				wrapFlags = number()
			}
		case "WPKY":
			if inClass && wrapFlags&wrapPasscode != 0 {
				kb.wrapped = append(kb.wrapped, value)
			}
		}
	}
	if kb.salt == nil || kb.iter == 0 || len(kb.wrapped) == 0 {
		return keybag{}, errors.New("keybag has no password-wrapped keys")
	}
	return kb, nil
}

// opens reports whether password unwraps the keybag's keys.
func (kb keybag) opens(password string) (bool, error) {
	secret := []byte(password)
	if kb.dpsl != nil && kb.dpic > 0 {
		first, err := pbkdf2.Key(sha256.New, password, kb.dpsl, kb.dpic, 32)
		if err != nil {
			return false, err
		}
		secret = first
	}
	key, err := pbkdf2.Key(sha1.New, string(secret), kb.salt, kb.iter, 32)
	if err != nil {
		return false, err
	}
	for _, w := range kb.wrapped {
		if _, ok := aesUnwrap(key, w); !ok {
			return false, nil
		}
	}
	return true, nil
}

// aesUnwrap is RFC 3394 key unwrap. ok is false when the integrity check
// fails, which is what a wrong key produces.
func aesUnwrap(kek, wrapped []byte) (key []byte, ok bool) {
	if len(wrapped) < 24 || len(wrapped)%8 != 0 {
		return nil, false
	}
	block, err := aes.NewCipher(kek)
	if err != nil {
		return nil, false
	}
	n := len(wrapped)/8 - 1
	a := append([]byte(nil), wrapped[:8]...)
	r := append([]byte(nil), wrapped[8:]...)
	buf := make([]byte, 16)
	for j := 5; j >= 0; j-- {
		for i := n; i >= 1; i-- {
			t := uint64(n*j + i)
			copy(buf, a)
			binary.BigEndian.PutUint64(buf[:8], binary.BigEndian.Uint64(a)^t)
			copy(buf[8:], r[(i-1)*8:i*8])
			block.Decrypt(buf, buf)
			copy(a, buf[:8])
			copy(r[(i-1)*8:i*8], buf[8:])
		}
	}
	iv := []byte{0xA6, 0xA6, 0xA6, 0xA6, 0xA6, 0xA6, 0xA6, 0xA6}
	return r, subtle.ConstantTimeCompare(a, iv) == 1
}
