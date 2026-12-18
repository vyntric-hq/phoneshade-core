// Command phoneshade-setup runs Phone Shade's full setup for the iPhone
// cabled to this computer and reports what it is doing as JSON, one event per
// line, on standard output. It is written to be driven by a small graphical
// shell (the Mac app in ../../mac), which shows the events in plain words and
// runs the command again whenever the person answers a question.
//
// Exit status: 0 the flow finished, 2 it paused and can be run again,
// 1 something is wrong with the command or this computer.
package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"os"
	"os/exec"
	"os/signal"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"syscall"
	"time"

	"github.com/danielpaulus/go-ios/ios/golog"

	"github.com/vyntric-hq/phoneshade-core/helper/core/fakedevice"
	"github.com/vyntric-hq/phoneshade-core/helper/core/internal/realdevice"
	"github.com/vyntric-hq/phoneshade-core/helper/core/internal/statefile"
	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

const (
	exitFinished = 0
	exitError    = 1
	exitPaused   = 2
)

const usage = `phoneshade-setup: full setup for the iPhone cabled to this computer.

  phoneshade-setup run [flags]      carry the setup as far as it can go
  phoneshade-setup status           show saved progress (does not touch the phone)
  phoneshade-setup start-over       forget saved progress (refused while the phone is empty)
  phoneshade-setup remove-copies    delete phone copies kept on this computer

"run" only reads the phone unless told otherwise:
  --begin                 start: make sure a fresh copy of the phone exists
  --erase-phone ID        ERASES the phone with this ID, once its copy has been
                          checked. Without this flag nothing is ever erased.
Run "phoneshade-setup run -h" for the rest.
`

// options are the knobs tests and the fake turn; real runs use defaults.
type options struct {
	pollEvery time.Duration // 0: the default
	fakePace  time.Duration
}

func main() {
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	os.Exit(run(ctx, os.Args[1:], os.Stdin, os.Stdout, os.Stderr, options{fakePace: 400 * time.Millisecond}))
}

func run(ctx context.Context, args []string, stdin io.Reader, stdout, stderr io.Writer, opts options) int {
	out := json.NewEncoder(stdout)
	fail := func(err error) int {
		fmt.Fprintln(stderr, "phoneshade-setup:", err)
		_ = out.Encode(map[string]any{"v": setup.EventVersion, "type": "error", "message": err.Error(), "busy": errors.Is(err, statefile.ErrBusy)})
		return exitError
	}
	if len(args) == 0 || args[0] == "-h" || args[0] == "--help" || args[0] == "help" {
		fmt.Fprint(stderr, usage)
		return exitError
	}
	command := args[0]
	fs := flag.NewFlagSet(command, flag.ContinueOnError)
	fs.SetOutput(stderr)
	var (
		stateDir    = fs.String("state-dir", "", "folder for saved progress and phone copies (default: Phone Shade's own folder)")
		deviceKind  = fs.String("device", "real", `"real", or "fake" to try the flow without a phone`)
		fakeKind    = fs.String("fake-scenario", "local", `with --device fake: "local", "password", "icloud", "lost" or "findmy"`)
		backupTool  = fs.String("backup-tool", "", "path to idevicebackup2 (default: beside this program, then Homebrew)")
		method      = fs.String("method", "auto", `where the phone's copy is kept: "auto", "icloud" or "local"`)
		begin       = fs.Bool("begin", false, "start the setup")
		findMyOff   = fs.Bool("find-my-is-off", false, "the person says Find My is off (used only when the phone cannot be asked)")
		answered    = fs.Bool("answer-settings", false, "the person has said which of Lockdown Mode and Stolen Device Protection are on (see the next two)")
		hasLockdown = fs.Bool("lockdown-mode-on", false, "with --answer-settings: the person says Lockdown Mode is on")
		hasSDP      = fs.Bool("stolen-device-protection-on", false, "with --answer-settings: the person says Stolen Device Protection is on")
		lockdownOff = fs.Bool("lockdown-mode-is-off", false, "the person says they have switched Lockdown Mode off")
		restored    = fs.Bool("restored-on-phone", false, "the person says the phone is back on its Home Screen (used only when the phone cannot be asked)")
		erasePhone  = fs.String("erase-phone", "", "ERASE the phone with this ID once its copy has been checked")
		passwordIn  = fs.Bool("password-stdin", false, "read the backup password from the first line of standard input")
		setPassword = fs.Bool("set-password", false, "with --password-stdin: the password is new; protect the phone's backups with it")
	)
	if err := fs.Parse(args[1:]); err != nil {
		return exitError
	}
	if fs.NArg() > 0 {
		return fail(fmt.Errorf("unexpected argument %q", fs.Arg(0)))
	}
	if *stateDir == "" {
		base, err := os.UserConfigDir()
		if err != nil {
			return fail(err)
		}
		*stateDir = filepath.Join(base, "Phone Shade", "Full Setup")
	}
	store, err := statefile.Open(*stateDir)
	if err != nil {
		return fail(err)
	}
	copiesDir := filepath.Join(*stateDir, "Copies")

	if command == "status" {
		st, ok, err := store.Load()
		if err != nil {
			return fail(err)
		}
		line := map[string]any{"v": setup.EventVersion, "type": "status", "state": nil}
		if ok {
			line["state"] = st
		}
		_ = out.Encode(line)
		return exitFinished
	}

	// Everything below changes saved progress, so only one copy may run.
	release, err := store.Lock()
	if err != nil {
		return fail(err)
	}
	defer release()

	cfg := setup.DefaultConfig(copiesDir)
	if opts.pollEvery > 0 {
		cfg.PollEvery = opts.pollEvery
	}
	var device setup.Device
	freeBytes := statefile.FreeBytes
	switch *deviceKind {
	case "real":
		golog.SetLogger(slog.New(slog.NewTextHandler(stderr, &slog.HandlerOptions{Level: slog.LevelWarn})))
		tool, err := findBackupTool(*backupTool)
		if err != nil {
			return fail(err)
		}
		if device, err = realdevice.New(tool); err != nil {
			return fail(err)
		}
	case "fake":
		fake, err := openFake(filepath.Join(*stateDir, "fake-phone.json"), *fakeKind, *restored, *method == "icloud")
		if err != nil {
			return fail(err)
		}
		fake.Pace = opts.fakePace
		device = fake
		// The pretend phone copies to a pretend disk with plenty of room.
		freeBytes = func(string) (uint64, error) { return 1 << 40, nil }
	default:
		return fail(fmt.Errorf(`--device must be "real" or "fake", not %q`, *deviceKind))
	}
	// The phone's ID is kept out of the log: error text from the phone's tools
	// and the path of its copy can both carry it.
	var phoneIDs []string
	if st, ok, err := store.Load(); err == nil && ok && st.Phone != nil {
		phoneIDs = append(phoneIDs, string(st.Phone.ID))
	}
	flow := setup.New(device, store, realClock{}, freeBytes, cfg, func(e setup.Event) {
		_ = out.Encode(e)
		if e.Phone != nil && !slices.Contains(phoneIDs, string(e.Phone.ID)) {
			phoneIDs = append(phoneIDs, string(e.Phone.ID))
		}
		record(stderr, filepath.Join(*stateDir, logName), e, phoneIDs)
	})

	switch command {
	case "start-over":
		if err := flow.StartOver(); err != nil {
			return fail(err)
		}
		_ = out.Encode(map[string]any{"v": setup.EventVersion, "type": "status", "state": nil})
		return exitFinished
	case "remove-copies":
		if st, ok, err := store.Load(); err != nil {
			return fail(err)
		} else if ok && setup.CopyStillNeeded(st) {
			return fail(errors.New("the copy on this computer is still needed to finish the setup"))
		}
		if err := os.RemoveAll(copiesDir); err != nil {
			return fail(err)
		}
		_ = out.Encode(map[string]any{"v": setup.EventVersion, "type": "copies_removed"})
		return exitFinished
	case "run":
	default:
		return fail(fmt.Errorf("unknown command %q", command))
	}

	req := setup.Request{
		Begin: *begin, FindMyIsOff: *findMyOff, RestoredOnPhone: *restored,
		ConfirmErase: setup.PhoneID(*erasePhone), LockdownModeIsOff: *lockdownOff,
	}
	if *answered {
		req.Settings = &setup.PhoneSettings{LockdownMode: *hasLockdown, StolenDeviceProtection: *hasSDP}
	} else if *hasLockdown || *hasSDP {
		return fail(errors.New("--lockdown-mode-on and --stolen-device-protection-on need --answer-settings"))
	}
	switch *method {
	case "auto":
	case "icloud", "local":
		req.Method = setup.Method(*method)
	default:
		return fail(fmt.Errorf(`--method must be "auto", "icloud" or "local", not %q`, *method))
	}
	if *setPassword && !*passwordIn {
		return fail(errors.New("--set-password needs --password-stdin"))
	}
	if *passwordIn {
		line, err := bufio.NewReader(stdin).ReadString('\n')
		if err != nil && err != io.EOF {
			return fail(fmt.Errorf("read password: %w", err))
		}
		password := strings.TrimRight(line, "\r\n")
		if password == "" {
			return fail(errors.New("the password on standard input is empty"))
		}
		if *setPassword {
			req.NewBackupPassword = password
		} else {
			req.BackupPassword = password
		}
	}

	result, err := flow.Run(ctx, req)
	if err != nil {
		return fail(err)
	}
	if result.Pause != nil {
		return exitPaused
	}
	return exitFinished
}

// logName is the file beside saved progress that keeps why each run stopped.
const logName = "setup.log"

// phoneIDShape matches an iPhone's hardware identifier, old style and new.
var phoneIDShape = regexp.MustCompile(`[0-9A-Fa-f]{8}-[0-9A-Fa-f]{16}|[0-9A-Fa-f]{40}`)

// logLimit is the size past which the log starts again.
const logLimit = 1 << 20

// record writes down each step a run started and why it stopped: to standard error for whoever is
// watching, and to a file so the reason is still there after the window has
// moved on. The reason is the flow's own code and detail, never wording for
// the person, and never the phone's name or a password; the phone's ID is
// struck out wherever error text carries it.
func record(stderr io.Writer, path string, e setup.Event, phoneIDs []string) {
	var line string
	switch e.Type {
	case setup.EventStepStarted:
		line = fmt.Sprintf("started step=%s method=%s", e.Step, e.Method)
	case setup.EventPaused:
		line = fmt.Sprintf("paused step=%s reason=%s may_be_erased=%t detail=%q", e.Pause.Step, e.Pause.Reason, e.Pause.PhoneMayBeErased, e.Pause.Detail)
	case setup.EventFinished:
		line = fmt.Sprintf("finished outcome=%s detail=%q", e.Outcome, e.Detail)
	default:
		return
	}
	for _, id := range phoneIDs {
		if id != "" {
			line = strings.ReplaceAll(line, id, "<phone>")
		}
	}
	// Before the phone has been read once its ID is not known here, so
	// anything shaped like one goes too.
	line = phoneIDShape.ReplaceAllString(line, "<phone>")
	if e.Type != setup.EventStepStarted {
		fmt.Fprintln(stderr, "phoneshade-setup:", line)
	}
	flags := os.O_CREATE | os.O_WRONLY | os.O_APPEND
	if info, err := os.Stat(path); err == nil && info.Size() > logLimit {
		flags = os.O_CREATE | os.O_WRONLY | os.O_TRUNC
	}
	f, err := os.OpenFile(path, flags, 0o600)
	if err != nil {
		return // the log is a courtesy; the run does not depend on it
	}
	defer f.Close()
	fmt.Fprintln(f, e.At.UTC().Format(time.RFC3339), line)
}

type realClock struct{}

func (realClock) Now() time.Time { return time.Now() }
func (realClock) Sleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-t.C:
		return nil
	}
}

// findBackupTool looks for idevicebackup2 where a packaged app keeps it
// (beside this program), then where Homebrew installs it.
func findBackupTool(explicit string) (string, error) {
	if explicit != "" {
		return explicit, nil
	}
	const name = "idevicebackup2"
	var candidates []string
	if exe, err := os.Executable(); err == nil {
		candidates = append(candidates, filepath.Join(filepath.Dir(exe), name))
	}
	candidates = append(candidates, "/opt/homebrew/bin/"+name, "/usr/local/bin/"+name)
	for _, c := range candidates {
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c, nil
		}
	}
	if path, err := exec.LookPath(name); err == nil {
		return path, nil
	}
	return "", fmt.Errorf("%s was not found; install libimobiledevice or pass --backup-tool", name)
}

// openFake loads the pretend phone kept beside the saved progress, so it
// carries on between runs the way a real phone would.
func openFake(path, scenario string, personSaysRestored, wantsCloud bool) (*fakedevice.Device, error) {
	const id = setup.PhoneID("FAKE-PHONE-0001")
	var world fakedevice.World
	data, err := os.ReadFile(path)
	switch {
	case err == nil:
		if err := json.Unmarshal(data, &world); err != nil {
			return nil, fmt.Errorf("read pretend phone: %w", err)
		}
		if world.FindMyOnRunsLeft > 0 {
			world.FindMyOnRunsLeft--
			if world.FindMyOnRunsLeft == 0 {
				for _, p := range world.Phones {
					p.Facts.FindMy = setup.No
				}
			}
		}
	case errors.Is(err, os.ErrNotExist):
		world.Phones = []*fakedevice.Phone{fakedevice.OrdinaryPhone(id, "")}
		switch scenario {
		case "local":
		case "password":
			// A phone that was backed up to a computer before: it already has a
			// backup password ("sunflower"), which the person may not remember.
			// iCloud Backup is on but has never finished, so choosing iCloud
			// waits for a backup, and the pretend one takes under a minute.
			world.Phones = []*fakedevice.Phone{fakedevice.OrdinaryPhone(id, "sunflower")}
			world.Phones[0].Facts.CloudBackupOn = setup.Yes
			world.CloudBackupTakes = 40 * time.Second
		case "lost":
			world.RestoreDropsSupervision, world.RefusesSupervisionAgain = true, true
		case "icloud":
			fakedevice.FinishCloudBackup(&world, id, time.Now())
		case "findmy":
			// Starts as most people's phones do, with Find My on. It stays on
			// for this run and the next (the look before the plan, then the one
			// after Start that asks for it to be switched off), and the run
			// after that finds it off.
			world.Phones[0].Facts.FindMy = setup.Yes
			world.FindMyOnRunsLeft = 2
		default:
			return nil, fmt.Errorf(`--fake-scenario must be "local", "password", "icloud", "lost" or "findmy", not %q`, scenario)
		}
	default:
		return nil, err
	}
	if !world.CloudBackupFinishesAt.IsZero() && !time.Now().Before(world.CloudBackupFinishesAt) {
		fakedevice.FinishCloudBackup(&world, id, time.Now())
		world.CloudBackupFinishesAt = time.Time{}
	} else if wantsCloud && world.CloudBackupTakes > 0 {
		world.CloudBackupFinishesAt = time.Now().Add(world.CloudBackupTakes)
		world.CloudBackupTakes = 0
	}
	if personSaysRestored {
		// With a pretend phone, saying so makes it so.
		for _, p := range world.Phones {
			if p.Facts.Supervised && p.Facts.SetupFinished != setup.Yes {
				fakedevice.RestoreFromCloud(&world, p.Facts.ID)
			}
		}
	}
	save := func(w fakedevice.World) {
		if data, err := json.Marshal(w); err == nil {
			_ = os.WriteFile(path, data, 0o600)
		}
	}
	save(world)
	return fakedevice.FromWorld(world, save), nil
}
