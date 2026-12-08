package statefile

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

func TestSaveLoadClearRoundTrip(t *testing.T) {
	s, err := Open(filepath.Join(t.TempDir(), "nested", "dir"))
	if err != nil {
		t.Fatal(err)
	}
	if _, ok, err := s.Load(); ok || err != nil {
		t.Fatalf("empty store: ok=%v err=%v", ok, err)
	}
	when := time.Date(2026, 12, 8, 9, 0, 0, 0, time.UTC)
	want := setup.State{Version: setup.StateVersion, Step: setup.StepErase, StartedAt: when, EraseRequestedAt: when,
		Phone: &setup.PhoneRecord{ID: "X"}, Method: setup.MethodLocal}
	if err := s.Save(want); err != nil {
		t.Fatal(err)
	}
	got, ok, err := s.Load()
	if err != nil || !ok {
		t.Fatalf("load: ok=%v err=%v", ok, err)
	}
	if got.Step != want.Step || !got.EraseRequestedAt.Equal(when) || got.Phone.ID != "X" {
		t.Fatalf("got %+v", got)
	}
	entries, _ := os.ReadDir(s.dir)
	if len(entries) != 1 {
		t.Fatalf("left %d files behind, want only the progress file", len(entries))
	}
	if info, _ := os.Stat(s.path()); info.Mode().Perm() != 0o600 {
		t.Fatalf("progress file mode %v, want 0600", info.Mode().Perm())
	}
	if err := s.Clear(); err != nil {
		t.Fatal(err)
	}
	if err := s.Clear(); err != nil {
		t.Fatalf("clearing twice: %v", err)
	}
	if _, ok, _ := s.Load(); ok {
		t.Fatal("progress survived Clear")
	}
}

func TestDamagedProgressIsAnErrorNotAFreshStart(t *testing.T) {
	s, _ := Open(t.TempDir())
	os.WriteFile(s.path(), []byte("{not json"), 0o600)
	if _, _, err := s.Load(); err == nil {
		t.Fatal("damaged progress was treated as none")
	}
}

func TestOnlyOneHelperAtATime(t *testing.T) {
	s, _ := Open(t.TempDir())
	release, err := s.Lock()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Lock(); !errors.Is(err, ErrBusy) {
		t.Fatalf("second lock: %v, want ErrBusy", err)
	}
	release()
	release2, err := s.Lock()
	if err != nil {
		t.Fatalf("lock after release: %v", err)
	}
	release2()
}

func TestFreeBytesWorksForAFolderThatDoesNotExistYet(t *testing.T) {
	n, err := FreeBytes(filepath.Join(t.TempDir(), "not", "made", "yet"))
	if err != nil || n == 0 {
		t.Fatalf("FreeBytes = %d, %v", n, err)
	}
}
