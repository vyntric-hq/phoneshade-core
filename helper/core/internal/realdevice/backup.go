package realdevice

import (
	"bufio"
	"bytes"
	"context"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"syscall"
	"time"

	"howett.net/plist"

	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

func (d *Device) ProtectBackups(ctx context.Context, id setup.PhoneID, password string) error {
	// For "encryption on" the tool reads the new password from either name.
	env := []string{"BACKUP_PASSWORD=" + password, "BACKUP_PASSWORD_NEW=" + password}
	return d.tool(ctx, env, nil, "", "-u", string(id), "encryption", "on")
}

func (d *Device) BackUp(ctx context.Context, id setup.PhoneID, dir string, progress func(float64)) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return fmt.Errorf("make backup folder: %w", err)
	}
	return d.tool(ctx, nil, progress, "Backup Successful", "-u", string(id), "backup", dir)
}

func (d *Device) Restore(ctx context.Context, id setup.PhoneID, b setup.LocalBackup, password string, progress func(float64)) error {
	// --system and --settings give back everything the backup holds, the
	// way Finder does. --source is the phone the backup was taken from.
	return d.tool(ctx, []string{"BACKUP_PASSWORD=" + password}, progress, "Restore Successful",
		"-u", string(id), "--source", string(b.Phone), "restore", "--system", "--settings", b.Dir)
}

var overallProgress = regexp.MustCompile(`\]\s+(\d+)% Finished`)

// stopGrace is how long a tool that was asked to stop is given before it is killed.
const stopGrace = 20 * time.Second

// tool runs idevicebackup2. The password travels in the environment, never
// on the command line where other programs could read it. success, when not
// empty, is the line the tool prints only when the whole operation worked.
func (d *Device) tool(ctx context.Context, env []string, progress func(float64), success string, args ...string) error {
	cmd := exec.CommandContext(ctx, d.BackupTool, args...)
	cmd.Env = append(os.Environ(), env...)
	// Its own process group, so stopping it also stops anything it started: a child left
	// holding the output open would keep this waiting long after the tool itself was gone.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	// Ask it to stop cleanly so it can close the backup, then insist.
	var insist *time.Timer
	cmd.Cancel = func() error {
		group := -cmd.Process.Pid
		insist = time.AfterFunc(stopGrace, func() { _ = syscall.Kill(group, syscall.SIGKILL) })
		return syscall.Kill(group, syscall.SIGINT)
	}
	cmd.WaitDelay = stopGrace
	out, err := cmd.StdoutPipe()
	if err != nil {
		return err
	}
	cmd.Stderr = cmd.Stdout
	if err := cmd.Start(); err != nil {
		return fmt.Errorf("start backup tool: %w", err)
	}
	tail := scanTool(out, progress)
	err = cmd.Wait()
	// Wait returns only after Cancel has: once the tool is gone its number may be given to
	// another process, which must never be the one killed.
	if insist != nil {
		insist.Stop()
	}
	if ctx.Err() != nil {
		return ctx.Err()
	}
	return classify(err, tail, success)
}

// scanTool reads the tool's output, which redraws its progress bar with
// carriage returns, and returns the last few lines for error reports.
func scanTool(out io.Reader, progress func(float64)) []string {
	sc := bufio.NewScanner(out)
	sc.Buffer(make([]byte, 64<<10), 1<<20)
	sc.Split(func(data []byte, atEOF bool) (int, []byte, error) {
		if i := bytes.IndexAny(data, "\r\n"); i >= 0 {
			return i + 1, data[:i], nil
		}
		if atEOF && len(data) > 0 {
			return len(data), data, nil
		}
		return 0, nil, nil
	})
	var tail []string
	for sc.Scan() {
		line := strings.TrimSpace(sc.Text())
		if line == "" {
			continue
		}
		if m := overallProgress.FindStringSubmatch(line); m != nil {
			if n, err := strconv.Atoi(m[1]); err == nil && progress != nil {
				progress(float64(n) / 100)
			}
			continue
		}
		if strings.HasPrefix(line, "[") {
			continue // per-file progress bar
		}
		tail = append(tail, line)
		if len(tail) > 8 {
			tail = tail[1:]
		}
	}
	return tail
}

// classify turns the tool's exit and last words into the port's errors.
func classify(err error, tail []string, success string) error {
	text := strings.Join(tail, " | ")
	lower := strings.ToLower(text)
	switch {
	case strings.Contains(lower, "no device found"):
		return fmt.Errorf("%w: %s", setup.ErrNotConnected, text)
	case strings.Contains(lower, "could not start service") || strings.Contains(lower, "password protected") || strings.Contains(lower, "pairing"):
		return fmt.Errorf("%w: %s", setup.ErrNotTrusted, text)
	case err != nil:
		return fmt.Errorf("backup tool failed (%v): %s", err, text)
	case success != "" && !strings.Contains(text, success):
		// Exit code 0 alone is not taken as proof.
		return fmt.Errorf("backup tool did not report %q: %s", success, text)
	}
	return nil
}

// CheckBackup reads the backup's own records on this computer.
func (d *Device) CheckBackup(ctx context.Context, b setup.LocalBackup, password string) error {
	_, err := call(ctx, func() (struct{}, error) { return struct{}{}, checkBackup(b, password) })
	return err
}

func checkBackup(b setup.LocalBackup, password string) error {
	dir := filepath.Join(b.Dir, string(b.Phone))
	var status struct {
		SnapshotState string `plist:"SnapshotState"`
	}
	if err := readPlist(filepath.Join(dir, "Status.plist"), &status); err != nil {
		return fmt.Errorf("%w: %v", errNoBackup, err)
	}
	if status.SnapshotState != "finished" {
		return fmt.Errorf("%w: state is %q", errNoBackup, status.SnapshotState)
	}
	var info struct {
		Target string `plist:"Target Identifier"`
	}
	if err := readPlist(filepath.Join(dir, "Info.plist"), &info); err != nil {
		return fmt.Errorf("%w: %v", errNoBackup, err)
	}
	if !strings.EqualFold(info.Target, string(b.Phone)) {
		return fmt.Errorf("the backup in %s is of a different phone", dir)
	}
	var manifest struct {
		IsEncrypted bool   `plist:"IsEncrypted"`
		KeyBag      []byte `plist:"BackupKeyBag"`
	}
	if err := readPlist(filepath.Join(dir, "Manifest.plist"), &manifest); err != nil {
		return fmt.Errorf("%w: %v", errNoBackup, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "Manifest.db")); err != nil {
		return fmt.Errorf("%w: %v", errNoBackup, err)
	}
	if !manifest.IsEncrypted {
		return fmt.Errorf("the backup in %s is not protected by a password, so it is missing saved passwords and Health data", dir)
	}
	kb, err := parseKeybag(manifest.KeyBag)
	if err != nil {
		return fmt.Errorf("read the backup's keys: %w", err)
	}
	ok, err := kb.opens(password)
	if err != nil {
		return fmt.Errorf("try the backup password: %w", err)
	}
	if !ok {
		return setup.ErrWrongBackupPassword
	}
	return nil
}

func readPlist(path string, into any) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	_, err = plist.Unmarshal(data, into)
	return err
}
