package setup_test

import (
	"context"
	"errors"
	"slices"
	"testing"
	"time"

	"github.com/vyntric-hq/phoneshade-core/helper/core/fakedevice"
	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

const (
	phoneA   = setup.PhoneID("PHONE-A")
	phoneB   = setup.PhoneID("PHONE-B")
	password = "correct horse"
	contents = "photos and messages"
)

// memStore is the saved progress; it outlives a Flow the way a file does.
type memStore struct {
	st      setup.State
	ok      bool
	failing error
	saves   int
}

func (m *memStore) Load() (setup.State, bool, error) { return m.st, m.ok, nil }
func (m *memStore) Clear() error                     { m.ok = false; return nil }
func (m *memStore) Save(st setup.State) error {
	if m.failing != nil {
		return m.failing
	}
	m.st, m.ok = st, true
	m.saves++
	return nil
}

// fakeClock moves only when the flow sleeps, so waits cost no real time.
type fakeClock struct{ now time.Time }

func (c *fakeClock) Now() time.Time { return c.now }
func (c *fakeClock) Sleep(ctx context.Context, d time.Duration) error {
	if err := ctx.Err(); err != nil {
		return err
	}
	c.now = c.now.Add(d)
	return nil
}

type rig struct {
	t      *testing.T
	dev    *fakedevice.Device
	store  *memStore
	clock  *fakeClock
	cfg    setup.Config
	free   uint64
	events []setup.Event
}

func newRig(t *testing.T, phones ...*fakedevice.Phone) *rig {
	t.Helper()
	return &rig{
		t: t, dev: fakedevice.New(phones...), store: &memStore{},
		clock: &fakeClock{now: time.Date(2026, 12, 8, 9, 0, 0, 0, time.UTC)},
		cfg:   setup.DefaultConfig("/backups"), free: 1 << 40,
	}
}

// run starts a brand-new Flow each time, as a new process would.
func (r *rig) run(req setup.Request) setup.Result {
	r.t.Helper()
	res, err := r.runCtx(context.Background(), req)
	if err != nil {
		r.t.Fatalf("Run: %v", err)
	}
	return res
}

func (r *rig) runCtx(ctx context.Context, req setup.Request) (setup.Result, error) {
	flow := setup.New(r.dev, r.store, r.clock, func(string) (uint64, error) { return r.free, nil }, r.cfg,
		func(e setup.Event) { r.events = append(r.events, e) })
	return flow.Run(ctx, req)
}

func (r *rig) wantPause(res setup.Result, reason setup.Reason, step setup.Step) {
	r.t.Helper()
	if res.Pause == nil {
		r.t.Fatalf("finished with %q, want pause %q", res.Outcome, reason)
	}
	if res.Pause.Reason != reason || res.Pause.Step != step {
		r.t.Fatalf("paused %q at %q (%s), want %q at %q", res.Pause.Reason, res.Pause.Step, res.Pause.Detail, reason, step)
	}
}

func (r *rig) wantOutcome(res setup.Result, want setup.Outcome) {
	r.t.Helper()
	if res.Pause != nil {
		r.t.Fatalf("paused %q at %q (%s), want outcome %q", res.Pause.Reason, res.Pause.Step, res.Pause.Detail, want)
	}
	if res.Outcome != want {
		r.t.Fatalf("outcome %q, want %q", res.Outcome, want)
	}
}

// wantUntouched fails if anything that changes a phone was called.
func (r *rig) wantUntouched() {
	r.t.Helper()
	for _, op := range []fakedevice.Op{fakedevice.OpErase, fakedevice.OpSupervise, fakedevice.OpRestore} {
		if n := r.dev.Count(op); n != 0 {
			r.t.Fatalf("%s was called %d times, want 0", op, n)
		}
	}
}

func (r *rig) phone(id setup.PhoneID) fakedevice.Phone {
	r.t.Helper()
	p, ok := r.dev.Phone(id)
	if !ok {
		r.t.Fatalf("no phone %s", id)
	}
	return p
}

func (r *rig) edit(id setup.PhoneID, change func(p *fakedevice.Phone)) {
	r.dev.Edit(func(w *fakedevice.World) {
		for _, p := range w.Phones {
			if p.Facts.ID == id {
				change(p)
			}
		}
	})
}

var (
	begin   = setup.Request{Begin: true, Settings: &setup.PhoneSettings{}, BackupPassword: password}
	confirm = setup.Request{BackupPassword: password, ConfirmErase: phoneA}
)

// toConfirmation takes a local-backup flow up to the erase question.
func (r *rig) toConfirmation() {
	r.t.Helper()
	r.wantPause(r.run(begin), setup.ReasonConfirmErase, setup.StepErase)
}

func cloudPhone(at time.Time) *fakedevice.Phone {
	p := fakedevice.OrdinaryPhone(phoneA, "")
	p.Facts.CloudBackupOn, p.Facts.LastCloudBackup, p.CloudContents = setup.Yes, at, contents
	return p
}

func TestLocalBackupFlowEndsSupervisedWithEverythingBack(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))

	// Nothing starts until the person asks.
	r.wantPause(r.run(setup.Request{}), setup.ReasonReadyToBegin, setup.StepCheck)
	if r.dev.Count(fakedevice.OpBackUp) != 0 {
		t.Fatal("backup started before the person asked")
	}
	if r.store.st.Method != setup.MethodLocal {
		t.Fatalf("method %q, want local for a phone without iCloud Backup", r.store.st.Method)
	}

	// The backup runs, then the flow stops at the erase question.
	r.toConfirmation()
	r.wantUntouched()

	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	p := r.phone(phoneA)
	if !p.Facts.Supervised || p.Facts.Organization != "Phone Shade" {
		t.Fatalf("phone not supervised by Phone Shade: %+v", p.Facts)
	}
	if p.Contents != contents {
		t.Fatalf("contents %q, want them back", p.Contents)
	}
	if n := r.dev.Count(fakedevice.OpErase); n != 1 {
		t.Fatalf("erased %d times, want 1", n)
	}
	// Erase, then supervise, then restore: never another order.
	var changes []fakedevice.Op
	for _, op := range r.dev.Calls() {
		if op == fakedevice.OpErase || op == fakedevice.OpSupervise || op == fakedevice.OpRestore || op == fakedevice.OpBackUp {
			changes = append(changes, op)
		}
	}
	// The second copy is the top-up made just before the erase.
	want := []fakedevice.Op{fakedevice.OpBackUp, fakedevice.OpBackUp, fakedevice.OpErase, fakedevice.OpSupervise, fakedevice.OpRestore}
	if !slices.Equal(changes, want) {
		t.Fatalf("order %v, want %v", changes, want)
	}
	last := r.events[len(r.events)-1]
	if last.Type != setup.EventFinished || last.Outcome != setup.OutcomeSupervised {
		t.Fatalf("last event %+v, want finished/supervised", last)
	}
	if !slices.ContainsFunc(r.events, func(e setup.Event) bool { return e.Type == setup.EventProgress && e.Step == setup.StepBackup }) {
		t.Fatal("no backup progress was reported")
	}

	// Running a finished flow again changes nothing.
	r.wantOutcome(r.run(setup.Request{}), setup.OutcomeSupervised)
	if n := r.dev.Count(fakedevice.OpErase); n != 1 {
		t.Fatalf("a finished flow erased again (%d)", n)
	}
}

func TestICloudFlowWaitsForAFreshBackupAndForThePersonToRestore(t *testing.T) {
	r := newRig(t, nil...)
	stale := r.clock.now.Add(-20 * time.Hour)
	r.dev = fakedevice.New(cloudPhone(stale))

	// iCloud is chosen because the helper can see it is on and has run.
	res := r.run(setup.Request{Begin: true, Settings: &setup.PhoneSettings{}})
	r.wantPause(res, setup.ReasonCloudBackupStale, setup.StepBackup)
	if r.store.st.Method != setup.MethodICloud {
		t.Fatalf("method %q, want icloud", r.store.st.Method)
	}
	if res.Pause.RetryAfterSeconds == 0 {
		t.Fatal("a stale iCloud backup should be re-checked without the person asking")
	}

	// The person taps Back Up Now; the helper sees it for itself.
	r.dev.Edit(func(w *fakedevice.World) { fakedevice.FinishCloudBackup(w, phoneA, r.clock.now) })
	r.wantPause(r.run(setup.Request{}), setup.ReasonConfirmErase, setup.StepErase)
	r.wantUntouched()

	// Erased and supervised; now the phone's own screens bring things back.
	r.wantPause(r.run(setup.Request{ConfirmErase: phoneA}), setup.ReasonRestoreOnPhone, setup.StepRestore)
	if p := r.phone(phoneA); !p.Facts.Supervised || p.Contents != "" {
		t.Fatalf("want an empty supervised phone, got %+v contents %q", p.Facts, p.Contents)
	}
	if r.dev.Count(fakedevice.OpRestore) != 0 || r.dev.Count(fakedevice.OpBackUp) != 0 {
		t.Fatal("the iCloud flow must not copy to or from this computer")
	}

	r.dev.Edit(func(w *fakedevice.World) { fakedevice.RestoreFromCloud(w, phoneA) })
	r.wantOutcome(r.run(setup.Request{}), setup.OutcomeSupervised)
	if p := r.phone(phoneA); p.Contents != contents {
		t.Fatalf("contents %q, want them back", p.Contents)
	}
}

func TestICloudRestoreNeedsThePersonsWordOnlyWhenThePhoneCannotSay(t *testing.T) {
	r := newRig(t)
	r.dev = fakedevice.New(cloudPhone(r.clock.now))
	r.wantPause(r.run(setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}), setup.ReasonConfirmErase, setup.StepErase)
	r.dev.Before(fakedevice.OpSupervise, func() error { return nil })
	r.wantPause(r.run(setup.Request{ConfirmErase: phoneA}), setup.ReasonRestoreOnPhone, setup.StepRestore)

	// While the phone says "still on the setup screens", the person's word is not taken.
	r.wantPause(r.run(setup.Request{RestoredOnPhone: true}), setup.ReasonRestoreOnPhone, setup.StepRestore)

	// A phone that cannot say needs the person to.
	r.dev.Edit(func(w *fakedevice.World) { fakedevice.RestoreFromCloud(w, phoneA) })
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Facts.SetupFinished = setup.Unknown })
	r.wantPause(r.run(setup.Request{}), setup.ReasonRestoreOnPhone, setup.StepRestore)
	r.wantOutcome(r.run(setup.Request{RestoredOnPhone: true}), setup.OutcomeSupervised)
}

func TestChecksStopTheFlowBeforeAnythingHappens(t *testing.T) {
	cases := []struct {
		name   string
		change func(r *rig, p *fakedevice.Phone)
		req    setup.Request
		want   setup.Reason
		step   setup.Step
	}{
		{"supervised by another organisation", func(_ *rig, p *fakedevice.Phone) {
			p.Facts.Supervised, p.Facts.Organization = true, "Acme Corp"
		}, begin, setup.ReasonManagedBySomeoneElse, setup.StepCheck},
		{"iOS before 27", func(_ *rig, p *fakedevice.Phone) { p.Facts.OSVersion = "26.4" }, begin, setup.ReasonOSTooOld, setup.StepCheck},
		{"still on setup screens", func(_ *rig, p *fakedevice.Phone) { p.Facts.SetupFinished = setup.No }, begin, setup.ReasonPhoneNotSetUp, setup.StepCheck},
		{"Find My on", func(_ *rig, p *fakedevice.Phone) { p.Facts.FindMy = setup.Yes }, begin, setup.ReasonFindMyOn, setup.StepCheck},
		{"Find My on, person says off", func(_ *rig, p *fakedevice.Phone) { p.Facts.FindMy = setup.Yes },
			setup.Request{Begin: true, Settings: &setup.PhoneSettings{}, BackupPassword: password, FindMyIsOff: true}, setup.ReasonFindMyOn, setup.StepCheck},
		{"Find My unreadable", func(_ *rig, p *fakedevice.Phone) { p.Facts.FindMy = setup.Unknown }, begin, setup.ReasonFindMyUnknown, setup.StepCheck},
		{"battery low", func(_ *rig, p *fakedevice.Phone) { p.Facts.BatteryPercent = 12 }, begin, setup.ReasonBatteryLow, setup.StepCheck},
		{"iCloud asked for but off", func(_ *rig, _ *fakedevice.Phone) {},
			setup.Request{Begin: true, Settings: &setup.PhoneSettings{}, Method: setup.MethodICloud}, setup.ReasonCloudBackupOff, setup.StepCheck},
		{"computer short of space", func(r *rig, p *fakedevice.Phone) { r.free = p.Facts.UsedBytes }, begin, setup.ReasonComputerStorageLow, setup.StepCheck},
		{"backups not protected", func(_ *rig, p *fakedevice.Phone) {
			p.BackupPassword, p.Facts.LocalBackupEncrypted = "", setup.No
		}, setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}, setup.ReasonBackupNotProtected, setup.StepBackup},
		{"backup password not given", func(_ *rig, _ *fakedevice.Phone) {}, setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}, setup.ReasonBackupPasswordNeeded, setup.StepBackup},
		{"backup password wrong", func(_ *rig, _ *fakedevice.Phone) {},
			setup.Request{Begin: true, Settings: &setup.PhoneSettings{}, BackupPassword: "guess"}, setup.ReasonBackupPasswordWrong, setup.StepBackup},
		{"phone locked", func(r *rig, p *fakedevice.Phone) {
			p.Trusted = false
			r.dev.Edit(func(w *fakedevice.World) { w.TrustNeedsOwner = true })
		}, begin, setup.ReasonPhoneNotTrusted, setup.StepConnect},
		{"no phone", func(_ *rig, p *fakedevice.Phone) { p.Unplugged = true }, begin, setup.ReasonPhoneNotConnected, setup.StepConnect},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := fakedevice.OrdinaryPhone(phoneA, password)
			r := newRig(t, p)
			tc.change(r, p)
			res := r.run(tc.req)
			r.wantPause(res, tc.want, tc.step)
			r.wantUntouched()
			// Confirming the erase cannot get past a failed check either.
			tc.req.ConfirmErase = phoneA
			r.wantPause(r.run(tc.req), tc.want, tc.step)
			r.wantUntouched()
			if got := r.phone(phoneA).Contents; got != contents {
				t.Fatalf("contents changed to %q", got)
			}
		})
	}
}

func TestStorageShortfallSaysHowMuchIsMissing(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, password)
	r := newRig(t, p)
	r.free = 10 << 30
	res := r.run(begin)
	r.wantPause(res, setup.ReasonComputerStorageLow, setup.StepCheck)
	need := p.Facts.UsedBytes + p.Facts.UsedBytes/10 + 5<<30 - r.free
	if res.Pause.NeedBytes != need {
		t.Fatalf("need %d bytes, want %d", res.Pause.NeedBytes, need)
	}
}

func TestFindMyUnreadableTakesThePersonsWordAndRemembersIt(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, password)
	p.Facts.FindMy = setup.Unknown
	r := newRig(t, p)
	r.wantPause(r.run(begin), setup.ReasonFindMyUnknown, setup.StepCheck)
	said := begin
	said.FindMyIsOff = true
	r.wantPause(r.run(said), setup.ReasonConfirmErase, setup.StepErase)
	// Not asked again on later runs.
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
}

func TestUnprotectedBackupsAreProtectedWithThePersonsNewPassword(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, "")
	r := newRig(t, p)
	r.wantPause(r.run(setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}), setup.ReasonBackupNotProtected, setup.StepBackup)
	r.wantPause(r.run(setup.Request{NewBackupPassword: "new pass"}), setup.ReasonConfirmErase, setup.StepErase)
	if got := r.phone(phoneA).BackupPassword; got != "new pass" {
		t.Fatalf("backup password %q, want the new one", got)
	}
	r.wantOutcome(r.run(setup.Request{BackupPassword: "new pass", ConfirmErase: phoneA}), setup.OutcomeSupervised)
	if got := r.phone(phoneA).Contents; got != contents {
		t.Fatalf("contents %q", got)
	}
}

func TestAlreadySupervisedPhoneNeedsNothing(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, password)
	p.Facts.Supervised, p.Facts.Organization = true, "Phone Shade"
	r := newRig(t, p)
	r.wantOutcome(r.run(setup.Request{}), setup.OutcomeAlreadySupervised)
	r.wantUntouched()
}

func TestEraseNeedsConfirmationForThisVeryPhone(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	for _, req := range []setup.Request{
		{BackupPassword: password},
		{BackupPassword: password, ConfirmErase: phoneB},
		{BackupPassword: password, Begin: true, Settings: &setup.PhoneSettings{}, FindMyIsOff: true, RestoredOnPhone: true},
	} {
		r.wantPause(r.run(req), setup.ReasonConfirmErase, setup.StepErase)
	}
	r.wantUntouched()
	// The confirmation is never saved: a run after a confirmed one asks again
	// unless the erase actually began.
	if !r.store.st.EraseRequestedAt.IsZero() {
		t.Fatal("erase recorded as requested without a confirmation")
	}
}

func TestEraseRechecksTheWayBackAtTheLastMoment(t *testing.T) {
	t.Run("wrong backup password", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.toConfirmation()
		// The copy is made again before the answer is given: only a fresh copy says for
		// certain what the phone's password is now.
		r.wantPause(r.run(setup.Request{BackupPassword: "guess", ConfirmErase: phoneA}), setup.ReasonBackupPasswordWrong, setup.StepBackup)
		r.wantPause(r.run(setup.Request{ConfirmErase: phoneA}), setup.ReasonBackupPasswordNeeded, setup.StepBackup)
		r.wantUntouched()
	})
	t.Run("backup password changed on the phone after the copy was made", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.toConfirmation()
		// In Finder, say: the phone now protects its backups with another password, and
		// the copy made earlier still carries the old one.
		r.edit(phoneA, func(p *fakedevice.Phone) { p.BackupPassword = "changed since" })
		copies := r.dev.Count(fakedevice.OpBackUp)
		r.wantPause(r.run(setup.Request{BackupPassword: "changed since"}), setup.ReasonConfirmErase, setup.StepErase)
		if r.dev.Count(fakedevice.OpBackUp) <= copies {
			t.Fatal("the new password was accepted without a fresh copy to check it against")
		}
		// The old one no longer opens anything, and is said to be wrong.
		r.wantPause(r.run(setup.Request{BackupPassword: password}), setup.ReasonBackupPasswordWrong, setup.StepBackup)
		r.wantUntouched()
		r.wantOutcome(r.run(setup.Request{BackupPassword: "changed since", ConfirmErase: phoneA}), setup.OutcomeSupervised)
		if got := r.phone(phoneA).Contents; got != contents {
			t.Fatalf("contents %q", got)
		}
	})
	t.Run("local copy gone", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.toConfirmation()
		r.dev.Edit(func(w *fakedevice.World) { clear(w.Backups) })
		// Without a copy there is no erase: the copy is made again first.
		r.dev.Before(fakedevice.OpErase, func() error {
			if n := r.dev.Count(fakedevice.OpBackUp); n < 2 {
				t.Errorf("erase reached with the copy gone (%d backups made)", n)
			}
			return nil
		})
		r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
		if got := r.phone(phoneA).Contents; got != contents {
			t.Fatalf("contents %q", got)
		}
	})
	t.Run("Find My turned back on", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.toConfirmation()
		r.edit(phoneA, func(p *fakedevice.Phone) { p.Facts.FindMy = setup.Yes })
		r.wantPause(r.run(confirm), setup.ReasonFindMyOn, setup.StepErase)
		r.wantUntouched()
	})
	t.Run("iCloud backup gone stale while waiting", func(t *testing.T) {
		r := newRig(t)
		r.dev = fakedevice.New(cloudPhone(r.clock.now))
		r.wantPause(r.run(setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}), setup.ReasonConfirmErase, setup.StepErase)
		r.clock.now = r.clock.now.Add(3 * time.Hour) // the person went for lunch
		r.wantPause(r.run(setup.Request{ConfirmErase: phoneA}), setup.ReasonCloudBackupStale, setup.StepBackup)
		r.wantUntouched()
	})
}

func TestUnplugDuringBackupResumes(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.dev.Before(fakedevice.OpBackUp, func() error {
		r.edit(phoneA, func(p *fakedevice.Phone) { p.Unplugged = true })
		return nil
	})
	res := r.run(begin)
	r.wantPause(res, setup.ReasonPhoneNotConnected, setup.StepBackup)
	if res.Pause.RetryAfterSeconds == 0 {
		t.Fatal("an unplugged phone should be looked for again without asking")
	}
	// An incomplete copy never counts as a way back.
	if r.store.st.Backup != nil {
		t.Fatal("an interrupted backup was recorded as done")
	}

	r.dev.Before(fakedevice.OpBackUp, nil)
	r.wantPause(r.run(begin), setup.ReasonPhoneNotConnected, setup.StepBackup)
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Unplugged = false })
	r.toConfirmation()
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
}

func TestUnplugRightAfterEraseResumesWithoutErasingOrAskingAgain(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.cfg.Limits.EraseReturn = 30 * time.Second
	r.dev.Before(fakedevice.OpErase, func() error {
		// The cable comes out as the phone restarts.
		r.dev.Before(fakedevice.OpPhones, func() error {
			r.edit(phoneA, func(p *fakedevice.Phone) { p.Unplugged = true })
			return nil
		})
		return nil
	})
	r.wantPause(r.run(confirm), setup.ReasonPhoneNotConnected, setup.StepErase)
	if r.store.st.EraseRequestedAt.IsZero() {
		t.Fatal("the erase request was not written down")
	}

	// Next day, new process, cable back in. No confirmation is passed: the
	// phone is already empty and the flow must simply carry on.
	r.dev.Before(fakedevice.OpPhones, nil)
	r.clock.now = r.clock.now.Add(24 * time.Hour)
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Unplugged, p.Away = false, 0 })
	// The emptied phone has to trust this computer again; the flow asks it
	// to and says "look again in a moment", which is what a shell then does.
	res := r.run(setup.Request{})
	r.wantPause(res, setup.ReasonPhoneNotTrusted, setup.StepErase)
	if res.Pause.RetryAfterSeconds == 0 {
		t.Fatal("want an automatic retry while the phone is asked to trust")
	}
	r.wantPause(r.run(setup.Request{}), setup.ReasonBackupPasswordNeeded, setup.StepRestore)
	r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
	if n := r.dev.Count(fakedevice.OpErase); n != 1 {
		t.Fatalf("erased %d times, want 1", n)
	}
	if got := r.phone(phoneA).Contents; got != contents {
		t.Fatalf("contents %q, want them back", got)
	}
}

func TestUnplugDuringSuperviseAndRestoreResumes(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.dev.Before(fakedevice.OpSupervise, func() error { return setup.ErrNotConnected })
	r.wantPause(r.run(confirm), setup.ReasonPhoneNotConnected, setup.StepSupervise)

	r.dev.Before(fakedevice.OpSupervise, nil)
	r.dev.Before(fakedevice.OpRestore, func() error { return errors.New("cable error mid-restore") })
	r.wantPause(r.run(setup.Request{BackupPassword: password}), setup.ReasonStepFailed, setup.StepRestore)
	if got := r.phone(phoneA).Contents; got != "" {
		t.Fatalf("contents %q after a failed restore", got)
	}

	r.dev.Before(fakedevice.OpRestore, nil)
	r.wantPause(r.run(setup.Request{BackupPassword: "guess"}), setup.ReasonBackupPasswordWrong, setup.StepRestore)
	r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
	if n := r.dev.Count(fakedevice.OpErase); n != 1 {
		t.Fatalf("erased %d times, want 1", n)
	}
}

func TestEraseThatNeverStartedAsksAgain(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.dev.Before(fakedevice.OpErase, func() error { return errors.New("phone refused") })
	res := r.run(confirm)
	r.wantPause(res, setup.ReasonEraseDidNotStart, setup.StepErase)
	if res.Pause.Detail != "phone refused" {
		t.Fatalf("detail %q", res.Pause.Detail)
	}
	if got := r.phone(phoneA).Contents; got != contents {
		t.Fatalf("contents %q", got)
	}
	// The earlier yes is spent.
	r.dev.Before(fakedevice.OpErase, nil)
	r.wantPause(r.run(setup.Request{BackupPassword: password}), setup.ReasonConfirmErase, setup.StepErase)
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
}

func TestSupervisionLostAfterRestoreIsReportedNotHidden(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.dev.Edit(func(w *fakedevice.World) { w.RestoreDropsSupervision, w.RefusesSupervisionAgain = true, true })
	r.toConfirmation()
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervisionLost)
	p := r.phone(phoneA)
	if p.Facts.Supervised || p.Contents != contents {
		t.Fatalf("want an unsupervised phone with its contents, got %+v %q", p.Facts, p.Contents)
	}
	last := r.events[len(r.events)-1]
	if last.Type != setup.EventFinished || last.Outcome != setup.OutcomeSupervisionLost {
		t.Fatalf("last event %+v", last)
	}
	// The copy is still on this computer and the record says where.
	if last.Backup == nil || last.Backup.Local == nil {
		t.Fatal("the finished event does not say where the copy is")
	}
}

func TestADifferentPhoneIsNeverTouched(t *testing.T) {
	t.Run("swapped before the erase", func(t *testing.T) {
		other := fakedevice.OrdinaryPhone(phoneB, password)
		other.Unplugged = true
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password), other)
		r.toConfirmation()
		r.edit(phoneA, func(p *fakedevice.Phone) { p.Unplugged = true })
		r.edit(phoneB, func(p *fakedevice.Phone) { p.Unplugged = false })
		// Even a confirmation naming the new phone does not move the flow onto it.
		for _, id := range []setup.PhoneID{phoneA, phoneB} {
			r.wantPause(r.run(setup.Request{BackupPassword: password, ConfirmErase: id}), setup.ReasonWrongPhone, setup.StepErase)
		}
		r.wantUntouched()
		if got := r.phone(phoneB).Contents; got != contents {
			t.Fatalf("the other phone's contents are %q", got)
		}
	})
	t.Run("swapped while the erased phone restarts", func(t *testing.T) {
		other := fakedevice.OrdinaryPhone(phoneB, password)
		other.Unplugged = true
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password), other)
		r.toConfirmation()
		r.dev.Before(fakedevice.OpErase, func() error {
			r.dev.Before(fakedevice.OpPhones, func() error {
				r.edit(phoneA, func(p *fakedevice.Phone) { p.Unplugged = true })
				r.edit(phoneB, func(p *fakedevice.Phone) { p.Unplugged = false })
				return nil
			})
			return nil
		})
		r.wantPause(r.run(confirm), setup.ReasonWrongPhone, setup.StepErase)
		r.wantPause(r.run(confirm), setup.ReasonWrongPhone, setup.StepErase)
		b := r.phone(phoneB)
		if b.Contents != contents || b.Facts.Supervised {
			t.Fatalf("the other phone was changed: %+v %q", b.Facts, b.Contents)
		}
		if r.dev.Count(fakedevice.OpSupervise) != 0 || r.dev.Count(fakedevice.OpRestore) != 0 {
			t.Fatal("the flow carried on with the wrong phone")
		}
	})
	t.Run("two phones on the cable", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password), fakedevice.OrdinaryPhone(phoneB, password))
		r.wantPause(r.run(begin), setup.ReasonMoreThanOnePhone, setup.StepConnect)
		r.edit(phoneB, func(p *fakedevice.Phone) { p.Unplugged = true })
		r.toConfirmation()
		r.edit(phoneB, func(p *fakedevice.Phone) { p.Unplugged = false })
		r.wantPause(r.run(confirm), setup.ReasonMoreThanOnePhone, setup.StepErase)
		r.wantUntouched()
	})
}

func TestCallsThatHangTimeOutAndCanBeRetried(t *testing.T) {
	short := 20 * time.Millisecond
	t.Run("reading the phone", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.cfg.Limits.Read = short
		r.dev.Hang(fakedevice.OpFacts)
		r.wantPause(r.run(begin), setup.ReasonTimedOut, setup.StepConnect)
		r.dev.Before(fakedevice.OpFacts, nil)
		r.toConfirmation()
	})
	t.Run("backup", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.cfg.Limits.BackUp = short
		r.dev.Hang(fakedevice.OpBackUp)
		r.wantPause(r.run(begin), setup.ReasonTimedOut, setup.StepBackup)
		r.wantUntouched()
		r.dev.Before(fakedevice.OpBackUp, nil)
		r.toConfirmation()
	})
	t.Run("erase request", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.toConfirmation()
		r.cfg.Limits.Erase = short
		r.dev.Hang(fakedevice.OpErase)
		// The phone is still here with everything on it: say so, do not guess.
		r.wantPause(r.run(confirm), setup.ReasonEraseDidNotStart, setup.StepErase)
		if got := r.phone(phoneA).Contents; got != contents {
			t.Fatalf("contents %q", got)
		}
	})
	t.Run("supervise and restore", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.toConfirmation()
		r.cfg.Limits.Supervise, r.cfg.Limits.Restore = short, short
		r.dev.Hang(fakedevice.OpSupervise)
		r.wantPause(r.run(confirm), setup.ReasonTimedOut, setup.StepSupervise)
		r.dev.Before(fakedevice.OpSupervise, nil)
		r.dev.Hang(fakedevice.OpRestore)
		r.wantPause(r.run(setup.Request{BackupPassword: password}), setup.ReasonTimedOut, setup.StepRestore)
		r.dev.Before(fakedevice.OpRestore, nil)
		r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
		if n := r.dev.Count(fakedevice.OpErase); n != 1 {
			t.Fatalf("erased %d times, want 1", n)
		}
	})
	t.Run("erased phone never comes back", func(t *testing.T) {
		r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
		r.toConfirmation()
		r.dev.Before(fakedevice.OpErase, func() error {
			r.dev.Before(fakedevice.OpPhones, func() error {
				r.edit(phoneA, func(p *fakedevice.Phone) { p.Unplugged = true })
				return nil
			})
			return nil
		})
		start := r.clock.now
		r.wantPause(r.run(confirm), setup.ReasonPhoneNotConnected, setup.StepErase)
		if waited := r.clock.now.Sub(start); waited < r.cfg.Limits.EraseReturn || waited > r.cfg.Limits.EraseReturn+time.Minute {
			t.Fatalf("waited %s for the phone, want about %s", waited, r.cfg.Limits.EraseReturn)
		}
	})
}

func TestErasedPhoneThatMustTrustAgainIsWaitedFor(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.cfg.Limits.EraseReturn = 30 * time.Second
	r.dev.Edit(func(w *fakedevice.World) { w.TrustNeedsOwner = true })
	r.wantPause(r.run(confirm), setup.ReasonPhoneNotTrusted, setup.StepErase)
	if r.dev.Count(fakedevice.OpRequestTrust) == 0 {
		t.Fatal("the phone was never asked to trust this computer")
	}
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Trusted = true }) // the person taps Trust
	r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
	if n := r.dev.Count(fakedevice.OpErase); n != 1 {
		t.Fatalf("erased %d times, want 1", n)
	}
}

func TestActivationLockAfterEraseIsExplainedAndRecoverable(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, password)
	p.Facts.FindMy = setup.Unknown // unreadable, and the person was mistaken
	r := newRig(t, p)
	said := begin
	said.FindMyIsOff = true
	r.wantPause(r.run(said), setup.ReasonConfirmErase, setup.StepErase)
	r.dev.Before(fakedevice.OpErase, func() error {
		r.edit(phoneA, func(p *fakedevice.Phone) { p.Facts.FindMy = setup.Yes })
		return nil
	})
	r.wantPause(r.run(confirm), setup.ReasonActivationLocked, setup.StepSupervise)
	// The person signs in on the phone; the flow carries on.
	r.edit(phoneA, func(p *fakedevice.Phone) { p.ActivationLocked = false })
	r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
}

func TestNoEraseWhenProgressCannotBeWrittenDown(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.store.failing = errors.New("disk full")
	if _, err := r.runCtx(context.Background(), confirm); err == nil {
		t.Fatal("want an error when progress cannot be saved")
	}
	r.wantUntouched()
}

func TestCancelledRunPausesAsInterrupted(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	ctx, cancel := context.WithCancel(context.Background())
	r.dev.Before(fakedevice.OpBackUp, func() error { cancel(); return nil })
	res, err := r.runCtx(ctx, begin)
	if err != nil {
		t.Fatal(err)
	}
	r.wantPause(res, setup.ReasonInterrupted, setup.StepBackup)
	r.dev.Before(fakedevice.OpBackUp, nil)
	r.toConfirmation()
}

func TestStartOverIsRefusedWhileThePhoneIsEmpty(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	flow := func() *setup.Flow {
		return setup.New(r.dev, r.store, r.clock, func(string) (uint64, error) { return r.free, nil }, r.cfg, func(setup.Event) {})
	}
	r.toConfirmation()
	firstDir := r.store.st.Backup.Local.Dir
	if err := flow().StartOver(); err != nil {
		t.Fatalf("StartOver before the erase: %v", err)
	}

	// A later flow keeps its copy somewhere else, so it cannot overwrite the first.
	r.clock.now = r.clock.now.Add(time.Hour)
	r.toConfirmation()
	if dir := r.store.st.Backup.Local.Dir; dir == firstDir {
		t.Fatalf("second flow reused %s", dir)
	}

	r.dev.Before(fakedevice.OpSupervise, func() error { return errors.New("not yet") })
	r.wantPause(r.run(confirm), setup.ReasonStepFailed, setup.StepSupervise)
	if err := flow().StartOver(); !errors.Is(err, setup.ErrMidway) {
		t.Fatalf("StartOver with an empty phone: %v, want ErrMidway", err)
	}
	r.dev.Before(fakedevice.OpSupervise, nil)
	r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
	if err := flow().StartOver(); err != nil {
		t.Fatalf("StartOver after finishing: %v", err)
	}
}

func TestThePersonCanChangeWhereTheCopyGoesUntilItIsMade(t *testing.T) {
	r := newRig(t)
	r.dev = fakedevice.New(cloudPhone(r.clock.now.Add(-20 * time.Hour)))
	r.edit(phoneA, func(p *fakedevice.Phone) { p.BackupPassword, p.Facts.LocalBackupEncrypted = password, setup.Yes })

	// iCloud is chosen; its backup is stale; the person prefers this computer.
	r.wantPause(r.run(setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}), setup.ReasonCloudBackupStale, setup.StepBackup)
	r.wantPause(r.run(setup.Request{Method: setup.MethodLocal}), setup.ReasonBackupPasswordNeeded, setup.StepBackup)
	// And back again, having forgotten the password.
	r.wantPause(r.run(setup.Request{Method: setup.MethodICloud}), setup.ReasonCloudBackupStale, setup.StepBackup)
	r.wantPause(r.run(setup.Request{Method: setup.MethodLocal, BackupPassword: password}), setup.ReasonConfirmErase, setup.StepErase)
	if r.store.st.Backup.Method != setup.MethodLocal {
		t.Fatalf("copy recorded as %q", r.store.st.Backup.Method)
	}
	// Once the copy is made, the place is settled.
	r.wantPause(r.run(setup.Request{Method: setup.MethodICloud, BackupPassword: password}), setup.ReasonConfirmErase, setup.StepErase)
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if r.dev.Count(fakedevice.OpRestore) != 1 {
		t.Fatal("the copy on this computer was not the one put back")
	}
}

func TestAnythingAddedAfterTheCopyIsStillThereAfterwards(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	// The person leaves the erase question open and keeps using the phone.
	r.clock.now = r.clock.now.Add(5 * time.Hour)
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Contents = contents + " and a new photo" })

	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if got := r.phone(phoneA).Contents; got != contents+" and a new photo" {
		t.Fatalf("contents %q: what was added after the first copy is gone", got)
	}
	// The top-up comes before the erase, and is checked before the erase.
	calls := r.dev.Calls()
	erase := slices.Index(calls, fakedevice.OpErase)
	topUp := slices.Index(calls[:erase], fakedevice.OpBackUp)
	for i, op := range calls[:erase] {
		if op == fakedevice.OpBackUp {
			topUp = i
		}
	}
	if r.dev.Count(fakedevice.OpBackUp) != 2 || !slices.Contains(calls[topUp:erase], fakedevice.OpCheckBackup) {
		t.Fatalf("want a second, checked copy just before the erase; calls: %v", calls)
	}
}

func TestATopUpThatFailsMeansNoErase(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.dev.Before(fakedevice.OpBackUp, func() error { return errors.New("cable error") })
	r.wantPause(r.run(confirm), setup.ReasonStepFailed, setup.StepErase)
	r.wantUntouched()
	// A phone swapped in while the top-up runs is caught before the erase.
	other := fakedevice.OrdinaryPhone(phoneB, password)
	r.dev.Before(fakedevice.OpBackUp, nil)
	r.dev.Before(fakedevice.OpCheckBackup, func() error {
		// Backups so far: the first, the failed top-up, its remake. The
		// fourth is the top-up before the erase.
		if r.dev.Count(fakedevice.OpBackUp) == 4 {
			r.dev.Edit(func(w *fakedevice.World) { w.Phones[0].Unplugged = true; w.Phones = append(w.Phones, other) })
		}
		return nil
	})
	r.wantPause(r.run(confirm), setup.ReasonWrongPhone, setup.StepErase)
	r.wantUntouched()
}

func TestSupervisionIsReadOnlyAfterTheRestoredPhoneHasRestarted(t *testing.T) {
	// The restore undoes supervision, but only once the phone restarts, and
	// the phone stays reachable for a moment first.
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.dev.Edit(func(w *fakedevice.World) {
		w.RestoreDropsSupervision, w.RefusesSupervisionAgain, w.LingerBeforeRestart = true, true, 3
	})
	r.toConfirmation()
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervisionLost)
	if got := r.phone(phoneA).Contents; got != contents {
		t.Fatalf("contents %q", got)
	}
}

func TestAPhoneThatNeverVisiblyRestartsIsGivenItsTimeThenRead(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	// The restart happens where the flow cannot see it.
	r.dev.Before(fakedevice.OpRestore, func() error {
		r.dev.Before(fakedevice.OpPhones, func() error {
			r.edit(phoneA, func(p *fakedevice.Phone) {
				if p.Restoring != nil {
					p.Contents, p.Restoring, p.Away = p.Restoring.Contents, nil, 0
					p.Facts.SetupFinished = setup.Yes
				}
			})
			return nil
		})
		return nil
	})
	start := r.clock.now
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if waited := r.clock.now.Sub(start); waited < r.cfg.Limits.RestoreSettle {
		t.Fatalf("read the result after %s, before the phone had its %s to restart", waited, r.cfg.Limits.RestoreSettle)
	}
}

func TestABackupDatedAheadOfThisMacsClockIsNotTrusted(t *testing.T) {
	// A Mac whose clock is a week slow sees a recent backup as coming from the future.
	// That says nothing about how old it really is, so it is never "fresh".
	r := newRig(t, nil...)
	r.dev = fakedevice.New(cloudPhone(r.clock.now.Add(6 * 24 * time.Hour)))
	r.wantPause(r.run(setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}), setup.ReasonCloudBackupStale, setup.StepBackup)
	if n := r.dev.Count(fakedevice.OpErase); n != 0 {
		t.Fatalf("erased on a backup it could not date (%d)", n)
	}
}

func TestProgressFromAnotherVersionStopsTheFlow(t *testing.T) {
	r := newRig(t)
	r.store.st = setup.State{Version: setup.StateVersion + 1, Step: setup.StepErase}
	r.store.ok = true
	if _, err := r.runCtx(context.Background(), setup.Request{Begin: true, Settings: &setup.PhoneSettings{}}); err == nil {
		t.Fatal("progress from another version was thrown away; it may record an erased phone")
	}
	if n := r.dev.Count(fakedevice.OpErase); n != 0 {
		t.Fatalf("erased (%d)", n)
	}
}

func TestFindMyIsAskedAboutOnlyAfterThePersonChoosesToStart(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, password)
	p.Facts.FindMy = setup.Yes
	r := newRig(t, p)
	// Reading what full setup is asks nothing of the phone yet.
	r.wantPause(r.run(setup.Request{}), setup.ReasonReadyToBegin, setup.StepCheck)
	r.wantPause(r.run(begin), setup.ReasonFindMyOn, setup.StepCheck)
	// The choice to start is remembered: switching Find My off is all that is left.
	p.Facts.FindMy = setup.No
	r.wantPause(r.run(setup.Request{BackupPassword: password}), setup.ReasonConfirmErase, setup.StepErase)
}

func TestTheTemporarySetupProfileIsRemovedEvenWhenARunWasCutOffAfterSupervising(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	// The phone is supervised, then the run dies before the profile comes off.
	r.dev.Before(fakedevice.OpRemoveProfile, func() error { return errors.New("killed mid-step") })
	r.wantPause(r.run(confirm), setup.ReasonStepFailed, setup.StepSupervise)
	if !r.phone(phoneA).SetupProfile {
		t.Fatal("the scenario needs the profile left on the phone")
	}

	// The next run finds the phone already supervised. It must not skip the removal.
	r.dev.Before(fakedevice.OpRemoveProfile, nil)
	r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
	if r.phone(phoneA).SetupProfile {
		t.Fatal("the temporary setup profile is still on the phone")
	}
	if n := r.dev.Count(fakedevice.OpSupervise); n != 1 {
		t.Fatalf("supervised %d times, want 1", n)
	}
}

func TestAPhoneFoundAlreadySupervisedHasALeftoverSetupProfileRemoved(t *testing.T) {
	// This computer remembers nothing (its saved progress is gone), the phone is ours.
	p := fakedevice.OrdinaryPhone(phoneA, password)
	p.Facts.Supervised, p.Facts.Organization = true, "Phone Shade"
	p.SetupProfile = true
	r := newRig(t, p)
	r.dev.Before(fakedevice.OpRemoveProfile, func() error { return errors.New("phone busy") })
	r.wantPause(r.run(setup.Request{}), setup.ReasonStepFailed, setup.StepCheck)

	r.dev.Before(fakedevice.OpRemoveProfile, nil)
	r.wantOutcome(r.run(setup.Request{}), setup.OutcomeAlreadySupervised)
	if r.phone(phoneA).SetupProfile {
		t.Fatal("the temporary setup profile is still on the phone")
	}
	r.wantUntouched()
}

func TestAnotherOrganisationsPhoneKeepsItsSettingsFiles(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, password)
	p.Facts.Supervised, p.Facts.Organization = true, "Some Employer"
	r := newRig(t, p)
	r.wantPause(r.run(setup.Request{}), setup.ReasonManagedBySomeoneElse, setup.StepCheck)
	if n := r.dev.Count(fakedevice.OpRemoveProfile); n != 0 {
		t.Fatalf("removed a profile from someone else's phone %d times", n)
	}
}

func TestThePersonIsAskedOnceWhatTheHelperCannotRead(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	// Starting alone is not an answer.
	r.wantPause(r.run(setup.Request{Begin: true, BackupPassword: password}), setup.ReasonAskPhoneSettings, setup.StepCheck)
	if last := r.events[len(r.events)-1]; last.SwitchedOff != nil {
		t.Fatalf("nothing is reported as switched off before the person answers: %+v", last.SwitchedOff)
	}
	r.wantUntouched()
	answered := setup.Request{BackupPassword: password, Settings: &setup.PhoneSettings{StolenDeviceProtection: true}}
	r.wantPause(r.run(answered), setup.ReasonConfirmErase, setup.StepErase)
	// A later, different answer does not replace the first.
	changed := confirm
	changed.Settings = &setup.PhoneSettings{LockdownMode: true}
	r.wantOutcome(r.run(changed), setup.OutcomeSupervised)
	end := r.events[len(r.events)-1].SwitchedOff
	if end == nil || !end.StolenDeviceProtection || end.LockdownMode || end.FindMy {
		t.Fatalf("the end reports %+v, want only Stolen Device Protection", end)
	}
}

func TestLockdownModeHoldsTheFlowUntilThePersonSaysItIsOff(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	on := setup.Request{Begin: true, BackupPassword: password, Settings: &setup.PhoneSettings{LockdownMode: true}}
	r.wantPause(r.run(on), setup.ReasonLockdownModeOn, setup.StepCheck)
	// Still held on a run that says nothing new.
	r.wantPause(r.run(setup.Request{BackupPassword: password}), setup.ReasonLockdownModeOn, setup.StepCheck)
	r.wantUntouched()
	r.wantPause(r.run(setup.Request{BackupPassword: password, LockdownModeIsOff: true}), setup.ReasonConfirmErase, setup.StepErase)
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if end := r.events[len(r.events)-1].SwitchedOff; end == nil || !end.LockdownMode {
		t.Fatalf("the end reports %+v, want Lockdown Mode", end)
	}
}

func TestFindMySeenOnIsRememberedForTheEnd(t *testing.T) {
	p := fakedevice.OrdinaryPhone(phoneA, password)
	p.Facts.FindMy = setup.Yes
	r := newRig(t, p)
	r.wantPause(r.run(begin), setup.ReasonFindMyOn, setup.StepCheck)
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Facts.FindMy = setup.No })
	r.toConfirmation()
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if end := r.events[len(r.events)-1].SwitchedOff; end == nil || !end.FindMy || end.StolenDeviceProtection {
		t.Fatalf("the end reports %+v, want only Find My", end)
	}
}

func TestARunStartedBeforeTheQuestionExistedEndsWithoutAnAnswer(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	// As saved by a version that never asked.
	st, _, _ := r.store.Load()
	st.SwitchedOff = setup.SwitchedOff{}
	if err := r.store.Save(st); err != nil {
		t.Fatal(err)
	}
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if end := r.events[len(r.events)-1].SwitchedOff; end != nil {
		t.Fatalf("the end reports %+v, want nothing", end)
	}
}

func TestFindMySwitchedBackOnBeforeTheEraseIsStillRemembered(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	// Off at the start, on again by the time the person agrees to the erase.
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Facts.FindMy = setup.Yes })
	r.wantPause(r.run(confirm), setup.ReasonFindMyOn, setup.StepErase)
	r.edit(phoneA, func(p *fakedevice.Phone) { p.Facts.FindMy = setup.No })
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if end := r.events[len(r.events)-1].SwitchedOff; end == nil || !end.FindMy {
		t.Fatalf("the end reports %+v, want Find My", end)
	}
}

// The first real erase (2026-12-17) left an empty phone and a window that said
// "nothing on your iPhone has changed", because a read of the erased phone
// failed while the flow was still on its erase step.
func TestAPauseAfterTheEraseIsAskedForSaysThePhoneMayBeEmpty(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	res := r.run(begin)
	r.wantPause(res, setup.ReasonConfirmErase, setup.StepErase)
	if res.Pause.PhoneMayBeErased {
		t.Fatal("before the erase is asked for, nothing has changed")
	}
	r.dev.Before(fakedevice.OpErase, func() error {
		r.dev.Before(fakedevice.OpFacts, func() error { return errors.New("the erased phone would not answer") })
		return nil
	})
	res = r.run(confirm)
	r.wantPause(res, setup.ReasonStepFailed, setup.StepErase)
	if !res.Pause.PhoneMayBeErased {
		t.Fatal("the erase was sent: the pause must say the phone may be empty")
	}
	res = r.run(setup.Request{})
	r.wantPause(res, setup.ReasonStepFailed, setup.StepErase)
	if !res.Pause.PhoneMayBeErased {
		t.Fatal("a later run must still say the phone may be empty")
	}
	// Once the phone answers, the flow carries on to the end with no second erase.
	r.dev.Before(fakedevice.OpFacts, nil)
	r.wantPause(r.run(setup.Request{}), setup.ReasonPhoneNotTrusted, setup.StepErase) // the empty phone trusts again
	r.wantPause(r.run(setup.Request{}), setup.ReasonBackupPasswordNeeded, setup.StepRestore)
	r.wantOutcome(r.run(setup.Request{BackupPassword: password}), setup.OutcomeSupervised)
	if n := r.dev.Count(fakedevice.OpErase); n != 1 {
		t.Fatalf("erased %d times, want 1", n)
	}
}

func TestAnEraseThatNeverStartedDoesNotSayThePhoneMayBeEmpty(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.dev.Before(fakedevice.OpErase, func() error { return errors.New("phone refused") })
	res := r.run(confirm)
	r.wantPause(res, setup.ReasonEraseDidNotStart, setup.StepErase)
	if res.Pause.PhoneMayBeErased {
		t.Fatal("the phone was seen still in use: it is not empty")
	}
}

// The first real restore (2026-12-17, iOS 27) brought everything back and took
// supervision off, and the flow ended there with nothing to show for the erase.
func TestSupervisionARestoreTookOffIsPutBack(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.dev.Edit(func(w *fakedevice.World) { w.RestoreDropsSupervision = true })
	r.toConfirmation()
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	p := r.phone(phoneA)
	if !p.Facts.Supervised || p.Contents != contents {
		t.Fatalf("want a supervised phone with its contents, got %+v %q", p.Facts, p.Contents)
	}
	if n := r.dev.Count(fakedevice.OpSuperviseAgain); n != 1 {
		t.Fatalf("asked the phone to take supervision back %d times, want 1", n)
	}
}

func TestAPhoneThatKeptSupervisionIsNotAskedAgain(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.toConfirmation()
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	if n := r.dev.Count(fakedevice.OpSuperviseAgain); n != 0 {
		t.Fatalf("asked a supervised phone %d times, want 0", n)
	}
}

func TestAFlowThatEndedWithSupervisionLostTriesAgainOnTheNextRun(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.dev.Edit(func(w *fakedevice.World) { w.RestoreDropsSupervision, w.RefusesSupervisionAgain = true, true })
	r.toConfirmation()
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervisionLost)
	last := r.events[len(r.events)-1]
	if last.Detail == "" {
		t.Fatal("the end does not say what the phone answered")
	}
	// A later version, or a phone in a better mood: the same saved flow, run again.
	r.dev.Edit(func(w *fakedevice.World) { w.RefusesSupervisionAgain = false })
	r.wantOutcome(r.run(setup.Request{}), setup.OutcomeSupervised)
	if n := r.dev.Count(fakedevice.OpErase); n != 1 {
		t.Fatalf("erased %d times, want 1", n)
	}
	if got := r.phone(phoneA).Contents; got != contents {
		t.Fatalf("contents %q", got)
	}
}

func TestAPhoneCutOffMidAnswerAfterTheRestoreIsRestartingNotBroken(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.dev.Edit(func(w *fakedevice.World) { w.LingerBeforeRestart = 2 })
	r.toConfirmation()
	// Straight after the restore the phone drops a read halfway, as the real one did.
	r.dev.Before(fakedevice.OpRestore, func() error {
		fails := 2
		r.dev.Before(fakedevice.OpFacts, func() error {
			if fails > 0 {
				fails--
				return errors.New("read supervision: EOF")
			}
			return nil
		})
		return nil
	})
	r.wantOutcome(r.run(confirm), setup.OutcomeSupervised)
	saw := false
	for _, e := range r.events {
		saw = saw || e.Type == setup.EventPhoneRestarting
	}
	if !saw {
		t.Fatal("the shell was never told the phone is restarting")
	}
}

func TestAPhoneThatDoesNotAnswerAboutSupervisionIsAskedAgainNotGivenUpOn(t *testing.T) {
	r := newRig(t, fakedevice.OrdinaryPhone(phoneA, password))
	r.dev.Edit(func(w *fakedevice.World) { w.RestoreDropsSupervision = true })
	r.toConfirmation()
	r.cfg.Limits.Supervise = 20 * time.Millisecond
	r.dev.Hang(fakedevice.OpSuperviseAgain)
	r.wantPause(r.run(confirm), setup.ReasonTimedOut, setup.StepVerify)
	r.dev.Before(fakedevice.OpSuperviseAgain, nil)
	r.cfg.Limits.Supervise = time.Minute
	r.wantOutcome(r.run(setup.Request{}), setup.OutcomeSupervised)
}
