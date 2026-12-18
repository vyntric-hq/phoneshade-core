// Package fakedevice is an in-memory stand-in for an iPhone on a cable. It
// behaves the way the flow needs a phone to behave (an erase empties it and
// makes it restart, a restore brings its contents back) and can be told to
// misbehave. The flow's tests run against it, and the command line tool can
// use it so the Mac app can be tried without a phone.
package fakedevice

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

// Op names a Device method, for hooks.
type Op string

const (
	OpPhones         Op = "phones"
	OpFacts          Op = "facts"
	OpRequestTrust   Op = "request_trust"
	OpProtectBackups Op = "protect_backups"
	OpBackUp         Op = "back_up"
	OpCheckBackup    Op = "check_backup"
	OpErase          Op = "erase"
	OpSupervise      Op = "supervise"
	OpRemoveProfile  Op = "remove_setup_profile"
	OpRestore        Op = "restore"
	OpSuperviseAgain Op = "supervise_again"
)

// Phone is one pretend iPhone.
type Phone struct {
	Facts setup.Facts `json:"facts"`
	// Contents stands for everything the owner keeps on the phone.
	Contents string `json:"contents"`
	// SetupProfile is whether the temporary settings file that supervising
	// installs is still on the phone.
	SetupProfile bool `json:"setup_profile,omitempty"`
	// Trusted is whether the phone trusts this computer.
	Trusted bool `json:"trusted"`
	// BackupPassword is the password protecting backups to a computer.
	BackupPassword string `json:"backup_password"`
	// CloudContents is what the newest iCloud backup holds.
	CloudContents string `json:"cloud_contents"`
	// Away counts the listings the phone stays off the cable for, as a
	// restarting phone does.
	Away int `json:"away"`
	// Unplugged keeps the phone off the cable until plugged back in.
	Unplugged bool `json:"unplugged"`
	// Linger counts the listings a just-restored phone stays on the cable
	// before it restarts, and Restoring is what the restart brings back.
	Linger    int     `json:"linger"`
	Restoring *Backup `json:"restoring,omitempty"`
	// ActivationLocked makes activation fail after an erase, as a phone
	// erased with Find My still on would.
	ActivationLocked bool `json:"activation_locked"`
}

// Backup is a copy kept on the pretend computer.
type Backup struct {
	Phone    setup.PhoneID `json:"phone"`
	Contents string        `json:"contents"`
	Password string        `json:"password"`
	Complete bool          `json:"complete"`
}

// World is everything the fake remembers; it can be saved and loaded.
type World struct {
	Phones  []*Phone           `json:"phones"`
	Backups map[string]*Backup `json:"backups"`
	// RestoreDropsSupervision makes a restore put back the phone's old
	// unsupervised state. The first real iPhone on iOS 27 did exactly this.
	RestoreDropsSupervision bool `json:"restore_drops_supervision"`
	// RefusesSupervisionAgain makes the restored phone turn SuperviseAgain down.
	RefusesSupervisionAgain bool `json:"refuses_supervision_again"`
	// LingerBeforeRestart is how many listings a restored phone stays
	// reachable before it restarts. A restore only takes effect, and only
	// then can undo supervision, once the phone has restarted.
	LingerBeforeRestart int `json:"linger_before_restart"`
	// FindMyOnRunsLeft stands in for the person switching Find My off part-way
	// through: it counts the runs of the command that still find it on. The
	// run that takes it to zero finds every phone's Find My off.
	FindMyOnRunsLeft int `json:"find_my_on_runs_left,omitempty"`
	// CloudBackupFinishesAt stands in for the person tapping Back Up Now: once
	// this time has passed, the next run finds a finished iCloud backup.
	CloudBackupFinishesAt time.Time `json:"cloud_backup_finishes_at,omitzero"`
	// CloudBackupTakes, when above zero, makes the first run that asks for
	// iCloud start such a pretend backup, which takes this long.
	CloudBackupTakes time.Duration `json:"cloud_backup_takes,omitempty"`
	// TrustNeedsOwner makes RequestTrust wait for TapTrust instead of
	// being answered at once.
	TrustNeedsOwner bool `json:"trust_needs_owner"`
}

// Device is the fake. The zero value is not usable; call New.
type Device struct {
	mu    sync.Mutex
	world World
	calls []Op
	// before runs ahead of an operation; a non-nil error fails it.
	before map[Op]func() error
	saved  func(World)
	// Pace, when set, makes backups and restores take ten steps of this
	// long each, so a shell's progress display has something to show.
	Pace time.Duration
}

// New returns a fake with the given phones on the cable.
func New(phones ...*Phone) *Device {
	return FromWorld(World{Phones: phones}, nil)
}

// FromWorld returns a fake over a saved World. saved, when not nil, is
// called with the World after every change.
func FromWorld(w World, saved func(World)) *Device {
	if w.Backups == nil {
		w.Backups = map[string]*Backup{}
	}
	return &Device{world: w, before: map[Op]func() error{}, saved: saved}
}

// OrdinaryPhone is a set-up, unsupervised iPhone with Find My off and
// backups protected by password, on a supported iOS.
func OrdinaryPhone(id setup.PhoneID, password string) *Phone {
	return &Phone{
		Facts: setup.Facts{
			ID: id, Name: "Sam's iPhone", Model: "iPhone17,1", OSVersion: "27.1",
			Activated: true, SetupFinished: setup.Yes,
			FindMy: setup.No, BatteryPercent: 80, UsedBytes: 64 << 30,
			LocalBackupEncrypted: setup.TriOf(password != ""), CloudBackupOn: setup.No,
		},
		Contents: "photos and messages", Trusted: true, BackupPassword: password,
	}
}

// Before installs a hook that runs ahead of every call to op. Returning an
// error makes the call fail with it. The hook may change the fake (unplug
// the phone, swap it) through the fake's other methods.
func (d *Device) Before(op Op, hook func() error) {
	d.mu.Lock()
	defer d.mu.Unlock()
	d.before[op] = hook
}

// Hang makes every call to op block until its context ends.
func (d *Device) Hang(op Op) { d.Before(op, func() error { return errHang }) }

var errHang = fmt.Errorf("hang")

// Calls lists the operations performed so far, in order.
func (d *Device) Calls() []Op {
	d.mu.Lock()
	defer d.mu.Unlock()
	return append([]Op(nil), d.calls...)
}

// Count is how many times op has been called.
func (d *Device) Count(op Op) int {
	n := 0
	for _, c := range d.Calls() {
		if c == op {
			n++
		}
	}
	return n
}

// Edit changes the fake's World under its lock: the test's hand on the
// phone (unplug it, turn Find My off, finish an iCloud backup).
func (d *Device) Edit(change func(w *World)) {
	d.mu.Lock()
	defer d.mu.Unlock()
	change(&d.world)
	d.persist()
}

// Phone returns a copy of the phone with that ID, cabled or not.
func (d *Device) Phone(id setup.PhoneID) (Phone, bool) {
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, p := range d.world.Phones {
		if p.Facts.ID == id {
			return *p, true
		}
	}
	return Phone{}, false
}

// RestoreFromCloud is the owner choosing "From iCloud Backup" on the phone
// and waiting for the Home Screen.
func RestoreFromCloud(w *World, id setup.PhoneID) {
	for _, p := range w.Phones {
		if p.Facts.ID == id {
			p.Contents = p.CloudContents
			p.Facts.SetupFinished = setup.Yes
			p.Facts.Activated = true
			if w.RestoreDropsSupervision {
				p.Facts.Supervised, p.Facts.Organization = false, ""
			}
		}
	}
}

// FinishCloudBackup is the phone completing an iCloud backup at the given time.
func FinishCloudBackup(w *World, id setup.PhoneID, at time.Time) {
	for _, p := range w.Phones {
		if p.Facts.ID == id {
			p.CloudContents = p.Contents
			p.Facts.CloudBackupOn = setup.Yes
			p.Facts.LastCloudBackup = at
		}
	}
}

func (d *Device) persist() {
	if d.saved != nil {
		d.saved(d.world)
	}
}

// pace reports progress up to 1, slowly when Pace is set.
func (d *Device) pace(ctx context.Context, progress func(float64)) error {
	for i := 1; i <= 10; i++ {
		if d.Pace > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(d.Pace):
			}
		}
		progress(float64(i) / 10)
	}
	return nil
}

// begin records the call, runs its hook and honours the context.
func (d *Device) begin(ctx context.Context, op Op) error {
	d.mu.Lock()
	d.calls = append(d.calls, op)
	hook := d.before[op]
	d.mu.Unlock()
	if hook != nil {
		if err := hook(); err == errHang {
			<-ctx.Done()
			return ctx.Err()
		} else if err != nil {
			return err
		}
	}
	return ctx.Err()
}

// cabled returns the phone if it is on the cable and trusted.
func (d *Device) cabled(id setup.PhoneID) (*Phone, error) {
	for _, p := range d.world.Phones {
		if p.Facts.ID == id {
			if p.Unplugged || p.Away > 0 {
				return nil, setup.ErrNotConnected
			}
			if !p.Trusted {
				return nil, setup.ErrNotTrusted
			}
			return p, nil
		}
	}
	return nil, setup.ErrNotConnected
}

func (d *Device) Phones(ctx context.Context) ([]setup.PhoneID, error) {
	if err := d.begin(ctx, OpPhones); err != nil {
		return nil, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	var ids []setup.PhoneID
	for _, p := range d.world.Phones {
		switch {
		case p.Unplugged:
		case p.Restoring != nil && p.Linger > 0:
			p.Linger--
			ids = append(ids, p.Facts.ID)
		case p.Restoring != nil && p.Away == 0:
			p.Away = 2 // the restart begins
		case p.Away > 0:
			p.Away--
			if p.Away == 0 && p.Restoring != nil {
				d.finishRestore(p)
			}
		default:
			ids = append(ids, p.Facts.ID)
		}
	}
	d.persist()
	return ids, nil
}

func (d *Device) Facts(ctx context.Context, id setup.PhoneID) (setup.Facts, error) {
	if err := d.begin(ctx, OpFacts); err != nil {
		return setup.Facts{}, err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return setup.Facts{}, err
	}
	return p.Facts, nil
}

func (d *Device) RequestTrust(ctx context.Context, id setup.PhoneID) error {
	if err := d.begin(ctx, OpRequestTrust); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	for _, p := range d.world.Phones {
		if p.Facts.ID == id && !p.Unplugged && p.Away == 0 && !d.world.TrustNeedsOwner {
			p.Trusted = true
		}
	}
	d.persist()
	return nil
}

func (d *Device) ProtectBackups(ctx context.Context, id setup.PhoneID, password string) error {
	if err := d.begin(ctx, OpProtectBackups); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return err
	}
	p.BackupPassword = password
	p.Facts.LocalBackupEncrypted = setup.Yes
	d.persist()
	return nil
}

func (d *Device) BackUp(ctx context.Context, id setup.PhoneID, dir string, progress func(float64)) error {
	d.mu.Lock()
	if p, err := d.cabled(id); err == nil {
		// A backup that is interrupted leaves an incomplete copy behind.
		d.world.Backups[dir] = &Backup{Phone: id, Password: p.BackupPassword}
	}
	d.mu.Unlock()
	progress(0)
	if err := d.begin(ctx, OpBackUp); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return err
	}
	if err := d.pace(ctx, progress); err != nil {
		return err
	}
	d.world.Backups[dir] = &Backup{Phone: id, Contents: p.Contents, Password: p.BackupPassword, Complete: true}
	d.persist()
	return nil
}

func (d *Device) CheckBackup(ctx context.Context, b setup.LocalBackup, password string) error {
	if err := d.begin(ctx, OpCheckBackup); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	_, err := d.backup(b, password)
	return err
}

func (d *Device) backup(b setup.LocalBackup, password string) (*Backup, error) {
	got, ok := d.world.Backups[b.Dir]
	switch {
	case !ok:
		return nil, fmt.Errorf("no backup in %s", b.Dir)
	case !got.Complete:
		return nil, fmt.Errorf("backup in %s is incomplete", b.Dir)
	case got.Phone != b.Phone:
		return nil, fmt.Errorf("backup in %s is of another phone", b.Dir)
	case got.Password != password:
		return nil, setup.ErrWrongBackupPassword
	}
	return got, nil
}

func (d *Device) Erase(ctx context.Context, id setup.PhoneID) error {
	if err := d.begin(ctx, OpErase); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return err
	}
	p.ActivationLocked = p.Facts.FindMy == setup.Yes
	f := p.Facts
	p.Facts = setup.Facts{
		ID: f.ID, Name: "iPhone", Model: f.Model, OSVersion: f.OSVersion,
		SetupFinished: setup.No, FindMy: setup.No, BatteryPercent: f.BatteryPercent,
		LocalBackupEncrypted: setup.No, CloudBackupOn: setup.No,
	}
	p.Contents, p.BackupPassword, p.Trusted = "", "", false
	p.Away = 2
	d.persist()
	return nil
}

func (d *Device) Supervise(ctx context.Context, id setup.PhoneID, s setup.Supervision) error {
	if err := d.begin(ctx, OpSupervise); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return err
	}
	if p.Facts.SetupFinished != setup.No {
		return fmt.Errorf("the phone is past its setup screens and refuses supervision")
	}
	if p.ActivationLocked {
		return setup.ErrActivationLocked
	}
	p.Facts.Activated = true
	p.Facts.Supervised, p.Facts.Organization = true, s.Organization
	p.SetupProfile = true
	d.persist()
	return nil
}

func (d *Device) SuperviseAgain(ctx context.Context, id setup.PhoneID, s setup.Supervision) error {
	if err := d.begin(ctx, OpSuperviseAgain); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return err
	}
	if d.world.RefusesSupervisionAgain {
		return fmt.Errorf("the phone is past its setup screens and refuses supervision")
	}
	p.Facts.Supervised, p.Facts.Organization = true, s.Organization
	d.persist()
	return nil
}

func (d *Device) RemoveSetupProfile(ctx context.Context, id setup.PhoneID) error {
	if err := d.begin(ctx, OpRemoveProfile); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return err
	}
	p.SetupProfile = false
	d.persist()
	return nil
}

func (d *Device) Restore(ctx context.Context, id setup.PhoneID, b setup.LocalBackup, password string, progress func(float64)) error {
	if err := d.begin(ctx, OpRestore); err != nil {
		return err
	}
	d.mu.Lock()
	defer d.mu.Unlock()
	p, err := d.cabled(id)
	if err != nil {
		return err
	}
	got, err := d.backup(b, password)
	if err != nil {
		return err
	}
	if err := d.pace(ctx, progress); err != nil {
		return err
	}
	// The contents are on the phone but nothing changes until it restarts.
	copied := *got
	p.Restoring, p.Linger, p.Away = &copied, d.world.LingerBeforeRestart, 0
	d.persist()
	return nil
}

// finishRestore is the phone coming back up with its restored contents.
func (d *Device) finishRestore(p *Phone) {
	p.Contents = p.Restoring.Contents
	p.Restoring = nil
	p.Facts.Name = "Sam's iPhone"
	p.Facts.Activated, p.Facts.SetupFinished = true, setup.Yes
	if d.world.RestoreDropsSupervision {
		p.Facts.Supervised, p.Facts.Organization = false, ""
	}
}

var _ setup.Device = (*Device)(nil)
