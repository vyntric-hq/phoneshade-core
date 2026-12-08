package realdevice

import (
	"bytes"
	"crypto/aes"
	"crypto/pbkdf2"
	"crypto/sha1"
	"crypto/sha256"
	"encoding/binary"
	"encoding/hex"
	"testing"
)

// RFC 3394 section 4.6: 256-bit key data wrapped with a 256-bit KEK.
func TestAESUnwrapMatchesRFC3394(t *testing.T) {
	kek, _ := hex.DecodeString("000102030405060708090A0B0C0D0E0F101112131415161718191A1B1C1D1E1F")
	wrapped, _ := hex.DecodeString("28C9F404C4B810F4CBCCB35CFB87F8263F5786E2D80ED326CBC7F0E71A99F43BFB988B9B7A02DD21")
	want, _ := hex.DecodeString("00112233445566778899AABBCCDDEEFF000102030405060708090A0B0C0D0E0F")
	got, ok := aesUnwrap(kek, wrapped)
	if !ok || !bytes.Equal(got, want) {
		t.Fatalf("unwrap = %x, %v; want %x", got, ok, want)
	}
	kek[0] ^= 1
	if _, ok := aesUnwrap(kek, wrapped); ok {
		t.Fatal("a wrong key passed the integrity check")
	}
}

// aesWrap is RFC 3394 wrap, used only to build a keybag for the test below.
func aesWrap(kek, key []byte) []byte {
	block, _ := aes.NewCipher(kek)
	n := len(key) / 8
	a := bytes.Repeat([]byte{0xA6}, 8)
	r := append([]byte(nil), key...)
	buf := make([]byte, 16)
	for j := 0; j <= 5; j++ {
		for i := 1; i <= n; i++ {
			copy(buf, a)
			copy(buf[8:], r[(i-1)*8:i*8])
			block.Encrypt(buf, buf)
			binary.BigEndian.PutUint64(a, binary.BigEndian.Uint64(buf[:8])^uint64(n*j+i))
			copy(r[(i-1)*8:i*8], buf[8:])
		}
	}
	return append(a, r...)
}

func tlv(tag string, value []byte) []byte {
	out := append([]byte(tag), 0, 0, 0, 0)
	binary.BigEndian.PutUint32(out[4:], uint32(len(value)))
	return append(out, value...)
}

func u32(n int) []byte { return binary.BigEndian.AppendUint32(nil, uint32(n)) }

func TestKeybagOpensOnlyWithItsPassword(t *testing.T) {
	salt, dpsl := bytes.Repeat([]byte{1}, 20), bytes.Repeat([]byte{2}, 20)
	first, _ := pbkdf2.Key(sha256.New, "correct horse", dpsl, 50, 32)
	kek, _ := pbkdf2.Key(sha1.New, string(first), salt, 30, 32)

	var bag []byte
	for _, e := range [][]byte{
		tlv("VERS", u32(5)), tlv("TYPE", u32(1)), tlv("UUID", make([]byte, 16)),
		tlv("HMCK", make([]byte, 40)), tlv("WRAP", u32(0)),
		tlv("SALT", salt), tlv("ITER", u32(30)), tlv("DPWT", u32(1)), tlv("DPIC", u32(50)), tlv("DPSL", dpsl),
		// A class key wrapped with the password key.
		tlv("UUID", make([]byte, 16)), tlv("CLAS", u32(1)), tlv("WRAP", u32(2)), tlv("KTYP", u32(0)),
		tlv("WPKY", aesWrap(kek, bytes.Repeat([]byte{7}, 32))),
		// One wrapped only by the phone's own key, which a password cannot open.
		tlv("UUID", make([]byte, 16)), tlv("CLAS", u32(2)), tlv("WRAP", u32(1)), tlv("WPKY", make([]byte, 40)),
	} {
		bag = append(bag, e...)
	}
	kb, err := parseKeybag(bag)
	if err != nil {
		t.Fatal(err)
	}
	if len(kb.wrapped) != 1 {
		t.Fatalf("%d password-wrapped keys, want 1", len(kb.wrapped))
	}
	if ok, err := kb.opens("correct horse"); err != nil || !ok {
		t.Fatalf("right password: %v, %v", ok, err)
	}
	if ok, _ := kb.opens("guess"); ok {
		t.Fatal("a wrong password opened the keybag")
	}
	if _, err := parseKeybag(bag[:len(bag)-10]); err == nil {
		t.Fatal("a truncated keybag was accepted")
	}
	if _, err := parseKeybag(tlv("VERS", u32(5))); err == nil {
		t.Fatal("a keybag with no keys was accepted")
	}
}
