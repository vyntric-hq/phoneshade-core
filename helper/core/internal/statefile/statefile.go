// Package statefile keeps the flow's saved progress in a folder on disk.
package statefile

import (
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"

	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

// Store is a setup.Store backed by one JSON file. A crash at any moment
// leaves either the old progress or the new, never half of each.
type Store struct{ dir string }

var _ setup.Store = (*Store)(nil)

// Open returns the store kept in dir, creating the folder if needed.
func Open(dir string) (*Store, error) {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, fmt.Errorf("make folder for saved progress: %w", err)
	}
	return &Store{dir: dir}, nil
}

func (s *Store) path() string { return filepath.Join(s.dir, "progress.json") }

func (s *Store) Load() (setup.State, bool, error) {
	data, err := os.ReadFile(s.path())
	if errors.Is(err, fs.ErrNotExist) {
		return setup.State{}, false, nil
	}
	if err != nil {
		return setup.State{}, false, err
	}
	var st setup.State
	if err := json.Unmarshal(data, &st); err != nil {
		// Never treat unreadable progress as "no progress": the phone may
		// be erased and this file is what says where its contents are.
		return setup.State{}, false, fmt.Errorf("saved progress in %s cannot be read: %w", s.path(), err)
	}
	return st, true, nil
}

func (s *Store) Save(st setup.State) error {
	data, err := json.MarshalIndent(st, "", "  ")
	if err != nil {
		return err
	}
	tmp, err := os.CreateTemp(s.dir, "progress-*.tmp")
	if err != nil {
		return err
	}
	defer os.Remove(tmp.Name()) // no effect once renamed
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Sync(); err != nil {
		tmp.Close()
		return err
	}
	if err := tmp.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp.Name(), s.path()); err != nil {
		return err
	}
	return syncDir(s.dir)
}

func (s *Store) Clear() error {
	err := os.Remove(s.path())
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	return err
}

func syncDir(dir string) error {
	d, err := os.Open(dir)
	if err != nil {
		return err
	}
	defer d.Close()
	// Some file systems cannot sync a folder; the rename has still happened.
	_ = d.Sync()
	return nil
}
