package setup

import (
	"context"
	"errors"
	"fmt"
	"path/filepath"
	"strconv"
	"strings"
	"time"
)

// Config holds the flow's fixed rules and time limits.
type Config struct {
	// Organization is the supervising name; a phone already supervised
	// under any other name is never touched.
	Organization string
	// SkipPanes are the setup screens the phone does not show afterwards.
	SkipPanes []string
	// MinOSMajor is the oldest iOS the flow accepts (see README: before
	// iOS 27 a restored backup carries the "not supervised" state with it).
	MinOSMajor int
	// MinBatteryPercent is the least charge the phone needs to start.
	MinBatteryPercent int
	// BackupDir is where a local backup is kept on this computer.
	BackupDir string
	// MaxCloudBackupAge is how old the newest iCloud backup may be when
	// the phone is erased.
	MaxCloudBackupAge time.Duration
	// PollEvery is how often the flow looks again while waiting.
	PollEvery time.Duration
	Limits    Limits
}

// Limits are the longest the flow waits for each thing before pausing.
type Limits struct {
	Read          time.Duration // listing phones, reading facts, asking for trust
	BackUp        time.Duration
	CheckBackup   time.Duration
	Erase         time.Duration // for the phone to accept the erase
	EraseReturn   time.Duration // for the erased phone to come back
	EraseDoubt    time.Duration // how long to watch a phone whose erase request failed
	Supervise     time.Duration
	Restore       time.Duration
	RestoreSettle time.Duration // for a restored phone to begin its restart
	RestoreReturn time.Duration // for the restored phone to come back
	CloudBackup   time.Duration // per run, for a fresh iCloud backup to appear
}

// DefaultConfig is the configuration Phone Shade ships.
func DefaultConfig(backupDir string) Config {
	return Config{
		Organization:      "Phone Shade",
		SkipPanes:         DefaultSkipPanes(),
		MinOSMajor:        27,
		MinBatteryPercent: 20,
		BackupDir:         backupDir,
		MaxCloudBackupAge: time.Hour,
		PollEvery:         3 * time.Second,
		Limits: Limits{
			Read:          30 * time.Second,
			BackUp:        12 * time.Hour,
			CheckBackup:   2 * time.Minute,
			Erase:         2 * time.Minute,
			EraseReturn:   15 * time.Minute,
			EraseDoubt:    90 * time.Second,
			Supervise:     10 * time.Minute,
			Restore:       12 * time.Hour,
			RestoreSettle: 10 * time.Minute,
			RestoreReturn: 30 * time.Minute,
			CloudBackup:   time.Minute,
		},
	}
}

// DefaultSkipPanes are the setup screens hidden after the erase: only ones
// that offer something to try or buy, or that the restored contents answer
// anyway. Screens where the person makes a real choice stay: language, Wi-Fi,
// Apple Account, passcode, Face ID, location, and above all the one that
// offers to bring their things back ("Restore").
func DefaultSkipPanes() []string {
	return []string{
		"Android", "DeviceToDeviceMigration", "TapToSetup", "WatchMigration",
		"OSShowCase", "Tips", "Welcome", "UpdateCompleted", "RestoreCompleted",
		"AppStore", "Payment", "ScreenTime", "Intelligence",
		"Appearance", "DisplayTone", "TrueToneDisplay", "Wallpaper", "LiquidGlass",
		"ActionButton", "CameraButton", "Multitasking", "Avatar", "TermsOfAddress",
		"SafetyAndHandling",
	}
}

// Request is what the person has said for this run. None of it is saved
// except that the flow was begun.
type Request struct {
	// Method chooses where the copy is kept; empty lets the flow choose.
	Method Method
	// Begin is the person asking for the flow to start. Nothing beyond
	// reading the phone happens without it.
	Begin bool
	// FindMyIsOff is the person saying Find My is off, used only when the
	// helper cannot read it from the phone.
	FindMyIsOff bool
	// Settings is the person's answer about the two settings the helper
	// cannot read. Nil until they have answered.
	Settings *PhoneSettings
	// LockdownModeIsOff is the person saying they have switched it off.
	LockdownModeIsOff bool
	// ConfirmErase names the phone the person has agreed to erase. The
	// erase is sent only when it matches the flow's phone.
	ConfirmErase PhoneID
	// BackupPassword opens the local backup.
	BackupPassword string
	// NewBackupPassword is a password the person has just chosen, for a
	// phone whose backups to a computer are not yet protected by one.
	NewBackupPassword string
	// RestoredOnPhone is the person saying the phone is back on its Home
	// Screen after restoring from iCloud, used only when the helper
	// cannot see that for itself.
	RestoredOnPhone bool
}

// PhoneSettings is which of the settings no computer can read are on.
type PhoneSettings struct {
	LockdownMode           bool
	StolenDeviceProtection bool
}

// Result is how a run ended: finished (Outcome set) or paused (Pause set).
type Result struct {
	Outcome Outcome
	Pause   *Pause
}

// Flow runs the full setup for one phone.
type Flow struct {
	device    Device
	store     Store
	clock     Clock
	freeBytes func(dir string) (uint64, error)
	cfg       Config
	emit      func(Event)
}

// New builds a Flow. freeBytes reports the free space on the disk holding
// dir; emit receives every Event in order.
func New(device Device, store Store, clock Clock, freeBytes func(dir string) (uint64, error), cfg Config, emit func(Event)) *Flow {
	return &Flow{device: device, store: store, clock: clock, freeBytes: freeBytes, cfg: cfg, emit: emit}
}

// Run carries the flow as far as it can go and returns why it stopped. It is
// safe to call again at any time: finished steps are not repeated, and the
// phone is always looked at afresh before anything is done to it.
//
// The error is non-nil only when the flow could not record its place. Then
// nothing further was done to the phone.
func (f *Flow) Run(ctx context.Context, req Request) (Result, error) {
	st, ok, err := f.store.Load()
	if err != nil {
		return Result{}, fmt.Errorf("read saved progress: %w", err)
	}
	if ok && st.Version != StateVersion {
		// Progress written by another version may record an erased phone. Starting over
		// would forget that, so stop instead.
		return Result{}, fmt.Errorf("saved progress is from another version of Phone Shade Setup (%d, this is %d)", st.Version, StateVersion)
	}
	if !ok {
		now := f.clock.Now()
		st = State{Version: StateVersion, Step: StepConnect, StartedAt: now, UpdatedAt: now}
	}
	if req.BackupPassword == "" {
		req.BackupPassword = req.NewBackupPassword
	}
	if st.Step == StepDone && st.Outcome == OutcomeSupervisionLost {
		// Not a settled ending: the phone has everything back and only
		// supervision is missing, which the last step can ask for again.
		st.Step, st.Outcome = StepVerify, ""
	}
	for st.Step != StepDone {
		step := st.Step
		f.send(Event{Type: EventStepStarted, Step: step, Method: st.Method})
		pause, err := f.runStep(ctx, &st, req)
		if err != nil {
			return Result{}, err
		}
		if pause != nil {
			if ctx.Err() != nil && pause.Reason != ReasonTimedOut {
				pause = &Pause{Reason: ReasonInterrupted, Detail: pause.Detail}
			}
			pause.Step = step
			pause.PhoneMayBeErased = !st.EraseRequestedAt.IsZero() || !st.ErasedAt.IsZero()
			// Keep what this run learned (a method chosen, what the person
			// said) so the next run does not ask again.
			if err := f.save(&st); err != nil {
				return Result{}, err
			}
			f.send(Event{Type: EventPaused, Step: step, Method: st.Method, Pause: pause, Backup: st.Backup, SwitchedOff: st.SwitchedOff.asked()})
			return Result{Pause: pause}, nil
		}
		if err := f.save(&st); err != nil {
			return Result{}, err
		}
		f.send(Event{Type: EventStepFinished, Step: step, Method: st.Method})
	}
	f.send(Event{Type: EventFinished, Step: StepDone, Method: st.Method, Outcome: st.Outcome, Detail: st.LostDetail, Backup: st.Backup, SwitchedOff: st.SwitchedOff.asked()})
	return Result{Outcome: st.Outcome}, nil
}

// ErrMidway is returned by StartOver while the phone is erased and does not
// yet have its contents back.
var ErrMidway = errors.New("the phone is erased and not yet restored; finish this flow first")

// StartOver forgets the flow so the next Run begins again. It refuses while
// the phone is erased and waiting for its contents, because the saved flow is
// what knows where they are. Copies kept on this computer are left alone.
func (f *Flow) StartOver() error {
	st, ok, err := f.store.Load()
	if err != nil {
		return fmt.Errorf("read saved progress: %w", err)
	}
	if ok && st.Step != StepDone && (!st.EraseRequestedAt.IsZero() || !st.ErasedAt.IsZero()) {
		return ErrMidway
	}
	return f.store.Clear()
}

// CopyStillNeeded reports whether a saved flow depends on the copy it keeps
// on this computer: the flow is unfinished and that copy is its way back.
func CopyStillNeeded(st State) bool {
	return st.Step != StepDone && st.Backup != nil && st.Backup.Method == MethodLocal
}

func (f *Flow) runStep(ctx context.Context, st *State, req Request) (*Pause, error) {
	switch st.Step {
	case StepConnect:
		return f.connect(ctx, st)
	case StepCheck:
		return f.check(ctx, st, req)
	case StepBackup:
		return f.backup(ctx, st, req)
	case StepErase:
		return f.erase(ctx, st, req)
	case StepSupervise:
		return f.supervise(ctx, st)
	case StepRestore:
		return f.restore(ctx, st, req)
	case StepVerify:
		return f.verify(ctx, st)
	}
	return nil, fmt.Errorf("saved progress names an unknown step %q", st.Step)
}

func (f *Flow) connect(ctx context.Context, st *State) (*Pause, error) {
	facts, pause := f.phone(ctx, st)
	if pause != nil {
		return pause, nil
	}
	st.Phone = &PhoneRecord{ID: facts.ID, Name: facts.Name, Model: facts.Model}
	st.Step = StepCheck
	return nil, nil
}

// check holds every rule about whether the flow may start. It only reads.
func (f *Flow) check(ctx context.Context, st *State, req Request) (*Pause, error) {
	facts, pause := f.phone(ctx, st)
	if pause != nil {
		return pause, nil
	}
	if facts.Supervised {
		if facts.Organization != f.cfg.Organization {
			return &Pause{Reason: ReasonManagedBySomeoneElse, Detail: facts.Organization}, nil
		}
		// A run that was cut off straight after supervising may have left
		// the temporary settings file behind, whatever this computer remembers.
		if pause := f.removeSetupProfile(ctx, facts.ID); pause != nil {
			return pause, nil
		}
		st.Outcome, st.Step = OutcomeAlreadySupervised, StepDone
		return nil, nil
	}
	if !inUse(facts) {
		return &Pause{Reason: ReasonPhoneNotSetUp}, nil
	}
	if major := osMajor(facts.OSVersion); major < f.cfg.MinOSMajor {
		return &Pause{Reason: ReasonOSTooOld, Detail: facts.OSVersion}, nil
	}
	method := req.Method
	if method == "" {
		method = st.Method
	}
	if method == "" {
		method = chooseMethod(facts)
	}
	switch method {
	case MethodICloud:
		if facts.CloudBackupOn != Yes {
			return &Pause{Reason: ReasonCloudBackupOff, Detail: string(facts.CloudBackupOn)}, nil
		}
	case MethodLocal:
		free, err := f.freeBytes(f.cfg.BackupDir)
		if err != nil {
			return &Pause{Reason: ReasonStepFailed, Detail: "read free space: " + err.Error()}, nil
		}
		if need := spaceNeeded(facts.UsedBytes); free < need {
			return &Pause{Reason: ReasonComputerStorageLow, NeedBytes: need - free}, nil
		}
	default:
		return nil, fmt.Errorf("unknown method %q", method)
	}
	st.Method = method

	if req.Begin && st.BegunAt.IsZero() {
		st.BegunAt = f.clock.Now()
	}
	if st.BegunAt.IsZero() {
		return &Pause{Reason: ReasonReadyToBegin}, nil
	}

	// What the person has to do to their phone comes after they have read
	// what full setup is and chosen to start, never before.
	off := &st.SwitchedOff
	if req.Settings != nil && off.AskedAt.IsZero() {
		off.AskedAt = f.clock.Now()
		off.LockdownMode = req.Settings.LockdownMode
		off.StolenDeviceProtection = req.Settings.StolenDeviceProtection
	}
	if off.AskedAt.IsZero() {
		return &Pause{Reason: ReasonAskPhoneSettings}, nil
	}
	if off.LockdownMode {
		if req.LockdownModeIsOff && off.LockdownModeOffSaidAt.IsZero() {
			off.LockdownModeOffSaidAt = f.clock.Now()
		}
		if off.LockdownModeOffSaidAt.IsZero() {
			return &Pause{Reason: ReasonLockdownModeOn}, nil
		}
	}
	if req.FindMyIsOff && st.FindMyOffSaidAt.IsZero() {
		st.FindMyOffSaidAt = f.clock.Now()
		// Whether it was on cannot be known here, so the end reminds.
		off.FindMy = true
	}
	if pause := f.findMyPause(facts, st); pause != nil {
		return pause, nil
	}
	if facts.BatteryPercent >= 0 && facts.BatteryPercent < f.cfg.MinBatteryPercent {
		return &Pause{Reason: ReasonBatteryLow, Detail: strconv.Itoa(facts.BatteryPercent), RetryAfterSeconds: 60}, nil
	}
	st.Step = StepBackup
	return nil, nil
}

// chooseMethod prefers iCloud only when the helper can itself see that
// iCloud Backup is on and has finished at least once. Otherwise it keeps the
// copy on this computer, where it can check the copy before erasing.
func chooseMethod(facts Facts) Method {
	if facts.CloudBackupOn == Yes && !facts.LastCloudBackup.IsZero() {
		return MethodICloud
	}
	return MethodLocal
}

// spaceNeeded is the free space a local backup wants: the phone's used
// space, a tenth more, and 5 GB so the computer is not left full.
func spaceNeeded(used uint64) uint64 {
	return used + used/10 + 5<<30
}

func (f *Flow) findMyPause(facts Facts, st *State) *Pause {
	switch facts.FindMy {
	case Yes:
		// Wherever it is seen on, the person is about to switch it off for
		// the setup, and the end reminds them to switch it back on.
		st.SwitchedOff.FindMy = true
		return &Pause{Reason: ReasonFindMyOn}
	case No:
		return nil
	}
	if st.FindMyOffSaidAt.IsZero() {
		return &Pause{Reason: ReasonFindMyUnknown}
	}
	return nil
}

func (f *Flow) backup(ctx context.Context, st *State, req Request) (*Pause, error) {
	facts, pause := f.phone(ctx, st)
	if pause != nil {
		return pause, nil
	}
	if !inUse(facts) || (req.Method != "" && req.Method != st.Method) {
		// Never copy a phone that is not in use: the copy would be empty.
		// And a change of mind about where the copy goes is still welcome
		// here; the checks run again for the new place.
		st.Step = StepCheck
		return nil, nil
	}
	if st.Method == MethodICloud {
		return f.cloudBackup(ctx, st, facts)
	}
	if facts.LocalBackupEncrypted != Yes {
		// Without a password the copy would leave out saved passwords,
		// Health data, Wi-Fi settings and call history.
		if req.NewBackupPassword == "" {
			return &Pause{Reason: ReasonBackupNotProtected, Detail: string(facts.LocalBackupEncrypted)}, nil
		}
		err := f.limited(ctx, f.cfg.Limits.Read, func(ctx context.Context) error {
			return f.device.ProtectBackups(ctx, st.Phone.ID, req.NewBackupPassword)
		})
		if err != nil {
			return f.failed(ctx, err), nil
		}
	}
	if req.BackupPassword == "" {
		return &Pause{Reason: ReasonBackupPasswordNeeded}, nil
	}
	local := LocalBackup{Dir: f.backupDir(st), Phone: st.Phone.ID}
	err := f.limited(ctx, f.cfg.Limits.BackUp, func(ctx context.Context) error {
		return f.device.BackUp(ctx, st.Phone.ID, local.Dir, f.progress(StepBackup))
	})
	if err != nil {
		return f.failed(ctx, err), nil
	}
	if pause := f.checkLocalBackup(ctx, local, req.BackupPassword); pause != nil {
		return pause, nil
	}
	st.Backup = &BackupRecord{Method: MethodLocal, Local: &local, ConfirmedAt: f.clock.Now()}
	st.Step = StepErase
	return nil, nil
}

// cloudBackup waits until the phone reports an iCloud backup recent enough
// to erase on. The person starts one on the phone; the helper watches for it.
func (f *Flow) cloudBackup(ctx context.Context, st *State, facts Facts) (*Pause, error) {
	deadline := f.clock.Now().Add(f.cfg.Limits.CloudBackup)
	for {
		if facts.CloudBackupOn != Yes {
			st.Step = StepCheck
			return nil, nil // the check step explains
		}
		if f.cloudBackupFresh(facts) {
			st.Backup = &BackupRecord{Method: MethodICloud, CloudBackupAt: facts.LastCloudBackup, ConfirmedAt: f.clock.Now()}
			st.Step = StepErase
			return nil, nil
		}
		if !f.clock.Now().Before(deadline) {
			return &Pause{Reason: ReasonCloudBackupStale, RetryAfterSeconds: 15}, nil
		}
		if err := f.clock.Sleep(ctx, f.cfg.PollEvery); err != nil {
			return &Pause{Reason: ReasonInterrupted}, nil
		}
		var pause *Pause
		if facts, pause = f.phone(ctx, st); pause != nil {
			return pause, nil
		}
	}
}

// backupDir is this flow's own folder. A later flow never writes into an
// earlier flow's copy, so a copy that is someone's only way back is never
// overwritten by a copy of an emptier phone.
func (f *Flow) backupDir(st *State) string {
	return filepath.Join(f.cfg.BackupDir, st.StartedAt.UTC().Format("20060102T150405Z"))
}

// inUse is whether the phone is a set-up phone with its owner's things on it.
func inUse(facts Facts) bool {
	return facts.Activated && facts.SetupFinished != No
}

// cloudClockSlack is how far ahead of this Mac's clock a backup date may be and
// still be believed.
const cloudClockSlack = 5 * time.Minute

// cloudBackupFresh is whether the last iCloud backup is recent enough to erase
// on. A date well ahead of this Mac's clock means the clock is wrong, and then
// "recent" can't be judged: that counts as not fresh, never as fresh.
func (f *Flow) cloudBackupFresh(facts Facts) bool {
	if facts.LastCloudBackup.IsZero() {
		return false
	}
	age := f.clock.Now().Sub(facts.LastCloudBackup)
	return age >= -cloudClockSlack && age <= f.cfg.MaxCloudBackupAge
}

func (f *Flow) checkLocalBackup(ctx context.Context, b LocalBackup, password string) *Pause {
	err := f.limited(ctx, f.cfg.Limits.CheckBackup, func(ctx context.Context) error {
		return f.device.CheckBackup(ctx, b, password)
	})
	if errors.Is(err, ErrWrongBackupPassword) {
		return &Pause{Reason: ReasonBackupPasswordWrong}
	}
	if err != nil {
		return f.failed(ctx, err)
	}
	return nil
}

// erase is the only step that destroys anything. It sends the erase only
// when, in this same run: the phone is the flow's phone, the way back has just
// been checked again, and the person has confirmed for that very phone.
func (f *Flow) erase(ctx context.Context, st *State, req Request) (*Pause, error) {
	facts, pause := f.phone(ctx, st)
	if pause != nil {
		return pause, nil
	}
	if st.Backup == nil || st.Backup.Method != st.Method {
		return nil, errors.New("erase reached without a confirmed backup")
	}
	watch := f.cfg.Limits.EraseReturn
	var sendErr error
	if st.EraseRequestedAt.IsZero() && facts.Activated {
		if pause, err := f.readyToErase(ctx, st, req, facts); pause != nil || err != nil {
			return pause, err
		}
		if st.Step != StepErase {
			return nil, nil // the way back went stale; an earlier step runs again
		}
		if req.ConfirmErase != st.Phone.ID {
			return &Pause{Reason: ReasonConfirmErase}, nil
		}
		if st.Method == MethodLocal {
			// The person may have used the phone since the copy was made.
			// Bring the copy up to date now, so the erase removes nothing
			// the copy does not hold.
			if pause := f.topUp(ctx, st, req); pause != nil {
				return pause, nil
			}
			f.send(Event{Type: EventStepStarted, Step: StepErase, Method: st.Method})
		}
		// Written first: if this process dies now, the next run knows an
		// erase may have been sent and looks at the phone to find out.
		st.EraseRequestedAt = f.clock.Now()
		if err := f.save(st); err != nil {
			return nil, err
		}
		sendErr = f.limited(ctx, f.cfg.Limits.Erase, func(ctx context.Context) error {
			return f.device.Erase(ctx, st.Phone.ID)
		})
		if sendErr != nil {
			// The phone may or may not have accepted it. Watch briefly.
			watch = f.cfg.Limits.EraseDoubt
		}
	}

	// An erased phone restarts and comes back not activated. A phone that
	// is already in that state (whoever erased it) has nothing left to
	// lose, and this flow holds its copy, so the flow carries on.
	deadline := st.EraseRequestedAt.Add(watch)
	facts, pause = f.waitFor(ctx, st, deadline, func(x Facts) bool { return !x.Activated })
	if pause != nil {
		if pause.Reason == ReasonTimedOut && facts.ID != "" {
			// The phone is here and still has everything on it: the
			// erase never happened. Ask again rather than assume.
			st.EraseRequestedAt = time.Time{}
			pause := &Pause{Reason: ReasonEraseDidNotStart}
			if sendErr != nil {
				pause.Detail = sendErr.Error()
			}
			return pause, nil
		}
		return pause, nil
	}
	st.ErasedAt = f.clock.Now()
	st.Step = StepSupervise
	return nil, nil
}

// topUp copies the phone again into the same folder (only what changed is
// copied), checks the result, and looks at the phone once more, since the
// copy can take a while.
func (f *Flow) topUp(ctx context.Context, st *State, req Request) *Pause {
	local := *st.Backup.Local
	err := f.limited(ctx, f.cfg.Limits.BackUp, func(ctx context.Context) error {
		return f.device.BackUp(ctx, st.Phone.ID, local.Dir, f.progress(StepBackup))
	})
	if err != nil {
		return f.failed(ctx, err)
	}
	if pause := f.checkLocalBackup(ctx, local, req.BackupPassword); pause != nil {
		return pause
	}
	st.Backup.ConfirmedAt = f.clock.Now()
	facts, pause := f.phone(ctx, st)
	if pause != nil {
		return pause
	}
	if !inUse(facts) || facts.Supervised {
		return &Pause{Reason: ReasonStepFailed, Detail: "the phone changed while it was being copied"}
	}
	return f.findMyPause(facts, st)
}

// readyToErase re-reads everything the erase depends on. If the way back is
// no longer good it sends the flow back a step instead of erasing.
func (f *Flow) readyToErase(ctx context.Context, st *State, req Request, facts Facts) (*Pause, error) {
	if facts.Supervised {
		// Not the state this flow left the phone in; the checks decide.
		st.Step = StepCheck
		return nil, nil
	}
	if pause := f.findMyPause(facts, st); pause != nil {
		return pause, nil
	}
	switch st.Method {
	case MethodICloud:
		if facts.CloudBackupOn != Yes || !f.cloudBackupFresh(facts) {
			st.Backup, st.Step = nil, StepBackup
		}
	case MethodLocal:
		if req.BackupPassword == "" {
			return &Pause{Reason: ReasonBackupPasswordNeeded}, nil
		}
		if pause := f.checkLocalBackup(ctx, *st.Backup.Local, req.BackupPassword); pause != nil {
			if pause.Reason == ReasonTimedOut || pause.Reason == ReasonInterrupted {
				return pause, nil
			}
			// The copy is missing or unfinished (an interrupted top-up
			// leaves it so), or the password does not open it. That last
			// one need not be a slip: a copy keeps the password the phone
			// had when it was made, so after the person changes the phone's
			// backup password the right one can never open the old copy.
			// Nothing has been erased: copy again. The fresh copy carries
			// the phone's password as it is now, and is checked against it.
			st.Backup, st.Step = nil, StepBackup
		}
	}
	return nil, nil
}

func (f *Flow) supervise(ctx context.Context, st *State) (*Pause, error) {
	if st.ErasedAt.IsZero() {
		return nil, errors.New("supervise reached before the phone was erased")
	}
	facts, pause := f.phone(ctx, st)
	if pause != nil {
		return pause, nil
	}
	if !f.supervisedByUs(facts) {
		err := f.limited(ctx, f.cfg.Limits.Supervise, func(ctx context.Context) error {
			return f.device.Supervise(ctx, st.Phone.ID, Supervision{Organization: f.cfg.Organization, SkipPanes: f.cfg.SkipPanes})
		})
		if errors.Is(err, ErrActivationLocked) {
			return &Pause{Reason: ReasonActivationLocked}, nil
		}
		if err != nil {
			return f.failed(ctx, err), nil
		}
		if facts, pause = f.phone(ctx, st); pause != nil {
			return pause, nil
		}
		if !f.supervisedByUs(facts) {
			return &Pause{Reason: ReasonStepFailed, Detail: "the phone did not report supervision afterwards"}, nil
		}
	}
	// Every time, not only straight after supervising: a run cut off between
	// the two would otherwise find the phone supervised and never come back.
	if pause := f.removeSetupProfile(ctx, st.Phone.ID); pause != nil {
		return pause, nil
	}
	st.SupervisedAt = f.clock.Now()
	st.Step = StepRestore
	return nil, nil
}

// removeSetupProfile takes the temporary settings file off a phone supervised
// by us. A failure pauses the flow, and the next run tries again.
func (f *Flow) removeSetupProfile(ctx context.Context, id PhoneID) *Pause {
	err := f.limited(ctx, f.cfg.Limits.Supervise, func(ctx context.Context) error {
		return f.device.RemoveSetupProfile(ctx, id)
	})
	if err != nil {
		return f.failed(ctx, fmt.Errorf("remove the temporary setup profile: %w", err))
	}
	return nil
}

func (f *Flow) supervisedByUs(facts Facts) bool {
	return facts.Supervised && facts.Organization == f.cfg.Organization
}

func (f *Flow) restore(ctx context.Context, st *State, req Request) (*Pause, error) {
	if st.Backup == nil {
		return nil, errors.New("restore reached without a backup")
	}
	if st.Method == MethodICloud {
		facts, pause := f.phone(ctx, st)
		if pause != nil {
			// While it restores, the phone restarts and may ask to
			// trust this computer again; neither is a problem.
			if pause.Reason == ReasonPhoneNotConnected || pause.Reason == ReasonPhoneNotTrusted {
				pause.RetryAfterSeconds = 15
			}
			return pause, nil
		}
		if facts.SetupFinished != Yes && !(facts.SetupFinished == Unknown && req.RestoredOnPhone) {
			return &Pause{Reason: ReasonRestoreOnPhone, Detail: string(facts.SetupFinished), RetryAfterSeconds: 15}, nil
		}
		st.RestoredAt = f.clock.Now()
		st.Step = StepVerify
		return nil, nil
	}

	if st.RestoredAt.IsZero() {
		if req.BackupPassword == "" {
			return &Pause{Reason: ReasonBackupPasswordNeeded}, nil
		}
		if _, pause := f.phone(ctx, st); pause != nil {
			return pause, nil
		}
		err := f.limited(ctx, f.cfg.Limits.Restore, func(ctx context.Context) error {
			return f.device.Restore(ctx, st.Phone.ID, *st.Backup.Local, req.BackupPassword, f.progress(StepRestore))
		})
		if errors.Is(err, ErrWrongBackupPassword) {
			return &Pause{Reason: ReasonBackupPasswordWrong}, nil
		}
		if err != nil {
			return f.failed(ctx, err), nil
		}
		st.RestoredAt = f.clock.Now()
		if err := f.save(st); err != nil {
			return nil, err
		}
	}
	// A restore only takes effect when the phone restarts, and that is also
	// when it could undo supervision. So the result is read only after the
	// phone has been seen to go away and come back. If the restart happened
	// where the flow could not see it (the helper was closed), the phone is
	// given its time and then read.
	f.send(Event{Type: EventPhoneRestarting, Step: StepRestore, Method: st.Method})
	settled := st.RestoredAt.Add(f.cfg.Limits.RestoreSettle)
	for st.RestartSeenAt.IsZero() && f.clock.Now().Before(settled) {
		_, pause := f.phone(ctx, st)
		switch {
		case pause == nil:
			if err := f.clock.Sleep(ctx, f.cfg.PollEvery); err != nil {
				return &Pause{Reason: ReasonInterrupted}, nil
			}
		case pause.Reason == ReasonInterrupted:
			return pause, nil
		case pause.Reason == ReasonPhoneNotConnected || pause.Reason == ReasonPhoneNotTrusted:
			st.RestartSeenAt = f.clock.Now()
			if err := f.save(st); err != nil {
				return nil, err
			}
		default:
			// Cut off in the middle of answering (the first real restore
			// ended a read with "EOF"). The phone is on its way down, which
			// is no problem, but it is not yet proof of the restart: only
			// the phone going off the cable is. Keep watching.
			if err := f.clock.Sleep(ctx, f.cfg.PollEvery); err != nil {
				return &Pause{Reason: ReasonInterrupted}, nil
			}
		}
	}
	deadline := f.clock.Now().Add(f.cfg.Limits.RestoreReturn)
	if _, pause := f.waitFor(ctx, st, deadline, func(Facts) bool { return true }); pause != nil {
		return pause, nil
	}
	st.Step = StepVerify
	return nil, nil
}

// verify reads the result from the phone. It reports what the phone says,
// never what the flow hoped for.
func (f *Flow) verify(ctx context.Context, st *State) (*Pause, error) {
	// A phone that has just restarted can take a moment to answer properly.
	facts, pause := f.waitFor(ctx, st, f.clock.Now().Add(4*f.cfg.Limits.Read), func(Facts) bool { return true })
	if pause != nil {
		return pause, nil
	}
	st.LostDetail = ""
	if !f.supervisedByUs(facts) && !facts.Supervised && facts.Activated {
		// The restore took supervision off with the rest of the phone's
		// management settings. While the phone is still on its setup
		// screens it can be given back, with everything else left as it is.
		err := f.limited(ctx, f.cfg.Limits.Supervise, func(ctx context.Context) error {
			return f.device.SuperviseAgain(ctx, st.Phone.ID, Supervision{Organization: f.cfg.Organization, SkipPanes: f.cfg.SkipPanes})
		})
		switch {
		case err == nil:
			if facts, pause = f.phone(ctx, st); pause != nil {
				return pause, nil
			}
			if !f.supervisedByUs(facts) {
				st.LostDetail = "the phone accepted supervision again but does not report it"
			}
		case ctx.Err() != nil, errors.Is(err, context.DeadlineExceeded), errors.Is(err, ErrNotConnected), errors.Is(err, ErrNotTrusted):
			// Nothing was decided: the phone was not there to ask.
			return f.failed(ctx, err), nil
		default:
			st.LostDetail = err.Error()
		}
	}
	if f.supervisedByUs(facts) {
		st.Outcome = OutcomeSupervised
	} else {
		st.Outcome = OutcomeSupervisionLost
	}
	st.Step = StepDone
	return nil, nil
}

// phone finds the flow's phone and reads its facts. It is called before
// every action, so a different phone on the cable is caught before anything is
// done to it.
func (f *Flow) phone(ctx context.Context, st *State) (Facts, *Pause) {
	var ids []PhoneID
	err := f.limited(ctx, f.cfg.Limits.Read, func(ctx context.Context) (err error) {
		ids, err = f.device.Phones(ctx)
		return err
	})
	if err != nil {
		return Facts{}, f.failed(ctx, err)
	}
	switch {
	case len(ids) == 0:
		return Facts{}, &Pause{Reason: ReasonPhoneNotConnected, RetryAfterSeconds: 3}
	case len(ids) > 1:
		return Facts{}, &Pause{Reason: ReasonMoreThanOnePhone, RetryAfterSeconds: 3}
	case st.Phone != nil && ids[0] != st.Phone.ID:
		return Facts{}, &Pause{Reason: ReasonWrongPhone, RetryAfterSeconds: 3}
	}
	id := ids[0]
	var facts Facts
	err = f.limited(ctx, f.cfg.Limits.Read, func(ctx context.Context) (err error) {
		facts, err = f.device.Facts(ctx, id)
		return err
	})
	if errors.Is(err, ErrNotTrusted) {
		// Make the phone ask. If asking fails the pause is the same: the
		// person unlocks the phone and the next run asks again.
		_ = f.limited(ctx, f.cfg.Limits.Read, func(ctx context.Context) error {
			return f.device.RequestTrust(ctx, id)
		})
		return Facts{}, &Pause{Reason: ReasonPhoneNotTrusted, RetryAfterSeconds: 3}
	}
	if err != nil {
		return Facts{}, f.failed(ctx, err)
	}
	if facts.ID != id {
		return Facts{}, &Pause{Reason: ReasonStepFailed, Detail: "the phone answered with a different identity"}
	}
	f.send(Event{Type: EventPhone, Step: st.Step, Method: st.Method, Phone: &facts})
	return facts, nil
}

// waitFor polls until the flow's phone is reachable and ready, or the
// deadline passes. On ReasonTimedOut the returned Facts are the last ones read
// (zero if the phone never answered).
func (f *Flow) waitFor(ctx context.Context, st *State, deadline time.Time, ready func(Facts) bool) (Facts, *Pause) {
	var last Facts
	for {
		facts, pause := f.phone(ctx, st)
		switch {
		case pause == nil && ready(facts):
			return facts, nil
		case pause == nil:
			last = facts
		case pause.Reason == ReasonInterrupted:
			return Facts{}, pause
		default:
			// A restarting phone drops off the cable, an erased one has to
			// trust this computer again, and one caught halfway down or up
			// fails or hangs on a read. All of it is waited out; if it lasts
			// to the deadline, the pause says what it was.
			last = Facts{}
		}
		if !f.clock.Now().Before(deadline) {
			if pause != nil {
				return Facts{}, pause
			}
			return last, &Pause{Reason: ReasonTimedOut}
		}
		if err := f.clock.Sleep(ctx, f.cfg.PollEvery); err != nil {
			return Facts{}, &Pause{Reason: ReasonInterrupted}
		}
	}
}

// limited runs fn with a time limit, so no call to the phone can hang the flow.
func (f *Flow) limited(ctx context.Context, limit time.Duration, fn func(context.Context) error) error {
	ctx, cancel := context.WithTimeout(ctx, limit)
	defer cancel()
	err := fn(ctx)
	if err == nil {
		return nil
	}
	if ctx.Err() != nil && !errors.Is(err, ctx.Err()) {
		return fmt.Errorf("%w: %v", ctx.Err(), err)
	}
	return err
}

// failed turns a Device error into the pause that explains it.
func (f *Flow) failed(ctx context.Context, err error) *Pause {
	switch {
	case ctx.Err() != nil:
		return &Pause{Reason: ReasonInterrupted, Detail: err.Error()}
	case errors.Is(err, context.DeadlineExceeded):
		return &Pause{Reason: ReasonTimedOut, Detail: err.Error()}
	case errors.Is(err, ErrNotConnected):
		return &Pause{Reason: ReasonPhoneNotConnected, Detail: err.Error(), RetryAfterSeconds: 3}
	case errors.Is(err, ErrNotTrusted):
		return &Pause{Reason: ReasonPhoneNotTrusted, Detail: err.Error(), RetryAfterSeconds: 3}
	}
	return &Pause{Reason: ReasonStepFailed, Detail: err.Error()}
}

func (f *Flow) progress(step Step) func(float64) {
	last := -1.0
	return func(fraction float64) {
		fraction = min(max(fraction, 0), 1)
		if fraction-last < 0.005 && fraction < 1 {
			return
		}
		last = fraction
		f.send(Event{Type: EventProgress, Step: step, Fraction: &fraction})
	}
}

func (f *Flow) save(st *State) error {
	st.UpdatedAt = f.clock.Now()
	if err := f.store.Save(*st); err != nil {
		return fmt.Errorf("save progress: %w", err)
	}
	return nil
}

func (f *Flow) send(e Event) {
	e.Version = EventVersion
	e.At = f.clock.Now()
	f.emit(e)
}

func osMajor(version string) int {
	major, _, _ := strings.Cut(version, ".")
	n, _ := strconv.Atoi(major)
	return n
}
