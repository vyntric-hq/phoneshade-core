package main

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/vyntric-hq/phoneshade-core/helper/core/internal/statefile"
	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

type cli struct {
	t   *testing.T
	dir string
}

// run invokes the command as a shell would and returns its exit status and
// the events it printed.
func (c cli) run(stdin string, args ...string) (int, []setup.Event) {
	c.t.Helper()
	var stdout, stderr bytes.Buffer
	args = append(args, "--state-dir", c.dir, "--device", "fake")
	code := run(context.Background(), args, strings.NewReader(stdin), &stdout, &stderr, options{pollEvery: time.Millisecond})
	var events []setup.Event
	for _, line := range strings.Split(strings.TrimSpace(stdout.String()), "\n") {
		var e setup.Event
		if err := json.Unmarshal([]byte(line), &e); err != nil {
			c.t.Fatalf("stdout is not JSON lines: %q (%v)", line, err)
		}
		events = append(events, e)
	}
	return code, events
}

func (c cli) wantPause(stdin string, reason setup.Reason, args ...string) setup.Event {
	c.t.Helper()
	code, events := c.run(stdin, args...)
	last := events[len(events)-1]
	if code != exitPaused || last.Type != setup.EventPaused || last.Pause.Reason != reason {
		c.t.Fatalf("exit %d, last event %+v (pause %+v); want pause %q", code, last, last.Pause, reason)
	}
	return last
}

func phoneID(events []setup.Event) string {
	for _, e := range events {
		if e.Phone != nil {
			return string(e.Phone.ID)
		}
	}
	return ""
}

func TestNothingBeginsUntilAsked(t *testing.T) {
	c := cli{t, t.TempDir()}
	// Reading only: the plan is offered, nothing has begun.
	paused := c.wantPause("", setup.ReasonReadyToBegin, "run")
	if paused.Method != setup.MethodLocal {
		t.Fatalf("method %q, want local", paused.Method)
	}
	// The pretend phone's backups have no password yet.
	c.wantPause("", setup.ReasonBackupNotProtected, "run", "--begin", "--answer-settings")
}

func TestEraseHappensOnlyWithTheFlagNamingThePhone(t *testing.T) {
	c := cli{t, t.TempDir()}
	c.wantPause("", setup.ReasonReadyToBegin, "run")
	paused := c.wantPause("hunter2\n", setup.ReasonConfirmErase, "run", "--begin", "--answer-settings", "--password-stdin", "--set-password")
	if paused.Backup == nil || paused.Backup.Local == nil {
		t.Fatalf("the erase question does not say where the copy is: %+v", paused)
	}
	_, events := c.run("", "run")
	id := phoneID(events)
	if id == "" {
		t.Fatal("no phone event")
	}

	// Without the flag, with the wrong ID, or without the password: no erase.
	c.wantPause("hunter2\n", setup.ReasonConfirmErase, "run", "--password-stdin")
	c.wantPause("hunter2\n", setup.ReasonConfirmErase, "run", "--password-stdin", "--erase-phone", "SOME-OTHER-PHONE")
	c.wantPause("", setup.ReasonBackupPasswordNeeded, "run", "--erase-phone", id)
	c.wantPause("wrong\n", setup.ReasonBackupPasswordWrong, "run", "--password-stdin", "--erase-phone", id)
	if code, _ := c.run("", "start-over"); code != exitFinished {
		t.Fatalf("start-over before the erase: exit %d", code)
	}

	// Begin again and go all the way.
	c.wantPause("hunter2\n", setup.ReasonConfirmErase, "run", "--begin", "--answer-settings", "--password-stdin")
	code, events := c.run("hunter2\n", "run", "--password-stdin", "--erase-phone", id)
	last := events[len(events)-1]
	if code != exitFinished || last.Type != setup.EventFinished || last.Outcome != setup.OutcomeSupervised {
		t.Fatalf("exit %d, last %+v", code, last)
	}
	var sawProgress bool
	for _, e := range events {
		if e.Version != setup.EventVersion {
			t.Fatalf("event without a version: %+v", e)
		}
		sawProgress = sawProgress || (e.Type == setup.EventProgress && e.Step == setup.StepRestore && e.Fraction != nil)
	}
	if !sawProgress {
		t.Fatal("no restore progress in the output")
	}

	// status reads the saved progress without a phone.
	var stdout bytes.Buffer
	if code := run(context.Background(), []string{"status", "--state-dir", c.dir}, strings.NewReader(""), &stdout, &bytes.Buffer{}, options{}); code != exitFinished {
		t.Fatalf("status exit %d", code)
	}
	var status struct {
		State *setup.State `json:"state"`
	}
	if err := json.Unmarshal(stdout.Bytes(), &status); err != nil || status.State == nil || status.State.Outcome != setup.OutcomeSupervised {
		t.Fatalf("status %s (%v)", stdout.String(), err)
	}
}

func TestICloudAndLostScenariosThroughTheCommandLine(t *testing.T) {
	c := cli{t, t.TempDir()}
	paused := c.wantPause("", setup.ReasonReadyToBegin, "run", "--fake-scenario", "icloud")
	if paused.Method != setup.MethodICloud {
		t.Fatalf("method %q, want icloud", paused.Method)
	}
	_, events := c.run("", "run", "--begin", "--answer-settings")
	id := phoneID(events)
	c.wantPause("", setup.ReasonRestoreOnPhone, "run", "--erase-phone", id)
	if code, _ := c.run("", "start-over"); code != exitError {
		t.Fatalf("start-over with an empty phone: exit %d, want refusal", code)
	}
	code, events := c.run("", "run", "--restored-on-phone")
	if last := events[len(events)-1]; code != exitFinished || last.Outcome != setup.OutcomeSupervised {
		t.Fatalf("exit %d, last %+v", code, last)
	}

	lost := cli{t, t.TempDir()}
	lost.wantPause("pw\n", setup.ReasonConfirmErase, "run", "--fake-scenario", "lost", "--begin", "--answer-settings", "--password-stdin", "--set-password")
	code, events = lost.run("pw\n", "run", "--password-stdin", "--erase-phone", id)
	if last := events[len(events)-1]; code != exitFinished || last.Outcome != setup.OutcomeSupervisionLost {
		t.Fatalf("exit %d, last %+v; want supervision_lost reported", code, last)
	}
}

func TestBadInvocationsAreErrorsNotRuns(t *testing.T) {
	c := cli{t, t.TempDir()}
	for _, args := range [][]string{
		{"run", "--method", "carrier-pigeon"},
		{"run", "--set-password"},
		{"run", "--password-stdin"}, // empty stdin
		{"run", "stray"},
		{"frobnicate"},
	} {
		var stdout, stderr bytes.Buffer
		args = append(args, "--state-dir", c.dir, "--device", "fake")
		if args[1] == "stray" {
			args = []string{"run", "--state-dir", c.dir, "--device", "fake", "stray"}
		}
		if code := run(context.Background(), args, strings.NewReader(""), &stdout, &stderr, options{}); code != exitError {
			t.Fatalf("%v: exit %d, want %d", args, code, exitError)
		}
	}
}

func TestSecondHelperIsRefusedWhileOneIsRunning(t *testing.T) {
	c := cli{t, t.TempDir()}
	store, err := statefile.Open(c.dir)
	if err != nil {
		t.Fatal(err)
	}
	release, err := store.Lock()
	if err != nil {
		t.Fatal(err)
	}
	defer release()
	var stdout bytes.Buffer
	code := run(context.Background(), []string{"run", "--state-dir", c.dir, "--device", "fake"}, strings.NewReader(""), &stdout, &bytes.Buffer{}, options{})
	if code != exitError || !strings.Contains(stdout.String(), `"busy":true`) {
		t.Fatalf("exit %d, output %s", code, stdout.String())
	}
}

func TestRemoveCopiesIsRefusedWhileTheCopyIsTheWayBack(t *testing.T) {
	c := cli{t, t.TempDir()}
	c.wantPause("pw\n", setup.ReasonConfirmErase, "run", "--begin", "--answer-settings", "--password-stdin", "--set-password")
	if code, _ := c.run("", "remove-copies"); code != exitError {
		t.Fatalf("remove-copies mid-flow: exit %d, want refusal", code)
	}
	if code, _ := c.run("", "start-over"); code != exitFinished {
		t.Fatal("start-over failed")
	}
	if code, _ := c.run("", "remove-copies"); code != exitFinished {
		t.Fatal("remove-copies after start-over failed")
	}
}

// A packaged app keeps idevicebackup2 beside the command (release.sh puts it
// there), and that one is used whatever else is installed on the computer.
func TestTheBackupToolBesideTheCommandIsTheOneUsed(t *testing.T) {
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	beside := filepath.Join(filepath.Dir(exe), "idevicebackup2")
	if err := os.WriteFile(beside, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Remove(beside) })

	got, err := findBackupTool("")
	if err != nil || got != beside {
		t.Fatalf("found %q (%v), want the one beside the command, %q", got, err, beside)
	}
	if got, _ := findBackupTool("/somewhere/else"); got != "/somewhere/else" {
		t.Fatalf("--backup-tool was not honoured: %q", got)
	}
}

func TestPretendPhoneKeepsFindMyOnUntilItHasBeenAskedAbout(t *testing.T) {
	path := filepath.Join(t.TempDir(), "fake-phone.json")
	ctx := context.Background()
	const id = setup.PhoneID("FAKE-PHONE-0001")

	// The look before the plan, the run after Start that asks, then the check again.
	for run, want := range []setup.Tri{setup.Yes, setup.Yes, setup.No, setup.No} {
		device, err := openFake(path, "findmy", false, false)
		if err != nil {
			t.Fatal(err)
		}
		if facts, err := device.Facts(ctx, id); err != nil || facts.FindMy != want {
			t.Fatalf("run %d: Find My = %v, err %v; want %v", run+1, facts.FindMy, err, want)
		}
	}
}

func TestTheAnswersAboutPhoneSettingsArriveAsFlags(t *testing.T) {
	c := cli{t, t.TempDir()}
	c.wantPause("", setup.ReasonAskPhoneSettings, "run", "--begin")
	c.wantPause("", setup.ReasonLockdownModeOn, "run", "--answer-settings", "--lockdown-mode-on")
	c.wantPause("", setup.ReasonBackupNotProtected, "run", "--lockdown-mode-is-off")
	if code, _ := c.run("", "run", "--lockdown-mode-on"); code == 0 {
		t.Fatal("an answer without --answer-settings was accepted")
	}
}

func TestAPhoneThatAlreadyHasABackupPasswordAsksForIt(t *testing.T) {
	c := cli{t, t.TempDir()}
	c.wantPause("", setup.ReasonReadyToBegin, "run", "--fake-scenario", "password")
	// The password was chosen some other time, so none can be set here: it is asked for.
	c.wantPause("", setup.ReasonBackupPasswordNeeded, "run", "--begin", "--answer-settings")
	c.wantPause("wrong\n", setup.ReasonBackupPasswordWrong, "run", "--password-stdin")
	c.wantPause("sunflower\n", setup.ReasonConfirmErase, "run", "--password-stdin")
}

func TestWhyARunStoppedIsWrittenDownBesideSavedProgress(t *testing.T) {
	c := cli{t, t.TempDir()}
	c.wantPause("", setup.ReasonReadyToBegin, "run")
	log, err := os.ReadFile(filepath.Join(c.dir, logName))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(log), "paused step=check reason=ready_to_begin may_be_erased=false") {
		t.Fatalf("log does not say why the run stopped: %q", log)
	}
	if strings.Contains(string(log), "FAKE-PHONE") {
		t.Fatalf("log names the phone: %q", log)
	}
}

func TestThePhonesIDIsStruckFromTheLog(t *testing.T) {
	var stderr bytes.Buffer
	path := filepath.Join(t.TempDir(), logName)
	record(&stderr, path, setup.Event{Type: setup.EventPaused, Pause: &setup.Pause{
		Reason: setup.ReasonStepFailed, Step: setup.StepErase, Detail: "open /Copies/x/PHONE-123: no such device PHONE-123 (00008140-001A2B3C4D5E6F70)",
	}}, []string{"PHONE-123"})
	log, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(string(log), "00008140") {
		t.Fatalf("an ID the run had not yet learned was written down: %q", log)
	}
	if strings.Contains(string(log), "PHONE-123") || strings.Contains(stderr.String(), "PHONE-123") {
		t.Fatalf("the phone's ID was written down: %q / %q", log, stderr.String())
	}
	if !strings.Contains(string(log), "no such device <phone>") {
		t.Fatalf("the reason was lost: %q", log)
	}
}
