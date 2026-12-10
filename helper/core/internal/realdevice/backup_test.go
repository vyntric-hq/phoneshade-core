package realdevice

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

// stubTool writes a shell script that stands in for idevicebackup2.
func stubTool(t *testing.T, script string) *Device {
	t.Helper()
	path := filepath.Join(t.TempDir(), "idevicebackup2")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"+script), 0o755); err != nil {
		t.Fatal(err)
	}
	d, err := New(path)
	if err != nil {
		t.Fatal(err)
	}
	return d
}

func TestBackUpReportsOverallProgressAndSuccess(t *testing.T) {
	d := stubTool(t, `printf 'Backup directory is "x"\n'
printf '\r[=====     ]  10%%'
printf '\r[==========]  40%% Finished\n'
printf '\r[==========] 100%% Finished\n'
printf 'Backup Successful.\n'`)
	var seen []float64
	err := d.BackUp(context.Background(), "UDID", t.TempDir(), func(f float64) { seen = append(seen, f) })
	if err != nil {
		t.Fatal(err)
	}
	if len(seen) != 2 || seen[0] != 0.4 || seen[1] != 1 {
		t.Fatalf("progress %v, want [0.4 1]", seen)
	}
}

func TestToolFailuresBecomePortErrors(t *testing.T) {
	cases := []struct {
		name, script string
		want         error
	}{
		{"no phone", `echo "No device found with udid UDID."; exit 255`, setup.ErrNotConnected},
		{"locked", `echo "ERROR: Could not start service com.apple.mobilebackup2: Password protected"; exit 255`, setup.ErrNotTrusted},
		{"exit 0 without the success line", `echo "Received 3 files"`, nil},
		{"restore failed", `echo "Restore Failed (Error Code 105)."; exit 151`, nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			d := stubTool(t, tc.script)
			err := d.Restore(context.Background(), "UDID", setup.LocalBackup{Dir: t.TempDir(), Phone: "UDID"}, "pw", func(float64) {})
			if err == nil {
				t.Fatal("want an error")
			}
			if tc.want != nil && !errors.Is(err, tc.want) {
				t.Fatalf("got %v, want %v", err, tc.want)
			}
		})
	}
}

func TestPasswordGoesInTheEnvironmentNotTheArguments(t *testing.T) {
	out := filepath.Join(t.TempDir(), "seen")
	d := stubTool(t, `echo "args: $*" > `+out+`; echo "env: $BACKUP_PASSWORD" >> `+out+`; echo "Restore Successful."`)
	if err := d.Restore(context.Background(), "UDID", setup.LocalBackup{Dir: "/b", Phone: "UDID"}, "s3cret", func(float64) {}); err != nil {
		t.Fatal(err)
	}
	seen, _ := os.ReadFile(out)
	args, env, _ := strings.Cut(string(seen), "\n")
	if strings.Contains(args, "s3cret") || !strings.Contains(env, "s3cret") {
		t.Fatalf("tool saw %q", seen)
	}
	if !strings.Contains(args, "restore --system --settings /b") {
		t.Fatalf("arguments %q", args)
	}
}

func TestHungToolIsStoppedWhenTimeRunsOut(t *testing.T) {
	// The sleep runs as a child of the stub and keeps its output open, as a real tool's
	// helper process might: stopping has to reach it too.
	d := stubTool(t, "sleep 30\ntrue")
	ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
	defer cancel()
	start := time.Now()
	err := d.BackUp(ctx, "UDID", t.TempDir(), func(float64) {})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("got %v, want deadline exceeded", err)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatal("the hung tool was not stopped")
	}
}

func TestCheckBackupRejectsMissingUnfinishedAndForeignBackups(t *testing.T) {
	dir := t.TempDir()
	b := setup.LocalBackup{Dir: dir, Phone: "UDID-1"}
	d := &Device{}
	check := func() error { return d.CheckBackup(context.Background(), b, "pw") }
	if err := check(); !errors.Is(err, errNoBackup) {
		t.Fatalf("empty folder: %v", err)
	}
	write := func(name, body string) {
		t.Helper()
		path := filepath.Join(dir, "UDID-1", name)
		os.MkdirAll(filepath.Dir(path), 0o700)
		doc := `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict>` + body + `</dict></plist>`
		if err := os.WriteFile(path, []byte(doc), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	write("Status.plist", `<key>SnapshotState</key><string>uploading</string>`)
	if err := check(); !errors.Is(err, errNoBackup) {
		t.Fatalf("unfinished: %v", err)
	}
	write("Status.plist", `<key>SnapshotState</key><string>finished</string>`)
	write("Info.plist", `<key>Target Identifier</key><string>SOMEONE-ELSE</string>`)
	if err := check(); err == nil || !strings.Contains(err.Error(), "different phone") {
		t.Fatalf("foreign: %v", err)
	}
	write("Info.plist", `<key>Target Identifier</key><string>udid-1</string>`)
	write("Manifest.plist", `<key>IsEncrypted</key><false/>`)
	write("Manifest.db", ``)
	if err := check(); err == nil || !strings.Contains(err.Error(), "not protected") {
		t.Fatalf("unprotected: %v", err)
	}
}
