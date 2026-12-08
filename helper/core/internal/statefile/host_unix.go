//go:build unix

package statefile

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"syscall"
)

// ErrBusy means another copy of the helper is already working in the folder.
var ErrBusy = errors.New("the helper is already running")

// Lock makes this process the only one working in the folder until release
// is called or the process ends. (The Windows port supplies its own.)
func (s *Store) Lock() (release func(), err error) {
	f, err := os.OpenFile(filepath.Join(s.dir, "lock"), os.O_CREATE|os.O_RDWR, 0o600)
	if err != nil {
		return nil, err
	}
	if err := syscall.Flock(int(f.Fd()), syscall.LOCK_EX|syscall.LOCK_NB); err != nil {
		f.Close()
		if errors.Is(err, syscall.EWOULDBLOCK) {
			return nil, ErrBusy
		}
		return nil, fmt.Errorf("lock saved progress: %w", err)
	}
	return func() { f.Close() }, nil
}

// FreeBytes is the free space on the disk that holds dir, or its nearest
// existing parent.
func FreeBytes(dir string) (uint64, error) {
	for {
		var fsStat syscall.Statfs_t
		err := syscall.Statfs(dir, &fsStat)
		if err == nil {
			return fsStat.Bavail * uint64(fsStat.Bsize), nil
		}
		parent := filepath.Dir(dir)
		if !errors.Is(err, syscall.ENOENT) || parent == dir {
			return 0, err
		}
		dir = parent
	}
}
