// Package setup is the whole "full setup" flow for one iPhone: back it up,
// erase it, supervise it, get its contents back, and confirm the result.
//
// The package owns every rule about what may happen to a phone and in what
// order. It talks to the phone only through the Device port, keeps its place in
// a Store so a run can be picked up after a crash or an unplugged cable, and
// reports what it is doing as Events. It contains no customer-facing wording:
// shells (the Mac app today, a Windows one later) turn event codes into copy.
package setup

import (
	"context"
	"errors"
	"time"
)

// PhoneID identifies one physical phone. It is the hardware identifier, so it
// is the same before and after the phone is erased.
type PhoneID string

// Tri is a fact the helper may be unable to read.
type Tri string

const (
	Yes     Tri = "yes"
	No      Tri = "no"
	Unknown Tri = "unknown"
)

// TriOf converts a readable boolean into a Tri.
func TriOf(b bool) Tri {
	if b {
		return Yes
	}
	return No
}

// Facts is what the helper reads from a phone. Reading never changes it.
type Facts struct {
	ID        PhoneID `json:"id"`
	Name      string  `json:"name"`
	Model     string  `json:"model"`
	OSVersion string  `json:"os_version"`

	// Activated is false while a freshly erased phone has not yet been
	// through Apple's activation.
	Activated bool `json:"activated"`
	// SetupFinished is whether the phone is past its setup screens and on
	// the Home Screen.
	SetupFinished Tri `json:"setup_finished"`
	// Supervised and Organization describe who, if anyone, supervises it.
	Supervised   bool   `json:"supervised"`
	Organization string `json:"organization,omitempty"`

	FindMy         Tri    `json:"find_my"`
	BatteryPercent int    `json:"battery_percent"` // -1 when unreadable
	UsedBytes      uint64 `json:"used_bytes"`      // 0 when unreadable

	// LocalBackupEncrypted is whether backups to a computer are protected
	// by a password the person chose.
	LocalBackupEncrypted Tri `json:"local_backup_encrypted"`
	// CloudBackupOn and LastCloudBackup describe iCloud Backup.
	CloudBackupOn   Tri       `json:"cloud_backup_on"`
	LastCloudBackup time.Time `json:"last_cloud_backup,omitzero"`
}

// LocalBackup points at a backup kept on this computer.
type LocalBackup struct {
	Dir   string  `json:"dir"`
	Phone PhoneID `json:"phone"`
}

// Supervision is how the phone is set up after the erase.
type Supervision struct {
	// Organization is the name iOS shows in Settings.
	Organization string
	// SkipPanes are the Setup Assistant screens the phone does not show.
	SkipPanes []string
}

// Errors a Device returns so the flow can tell the person what to do. Any
// other error is treated as "this step did not work, it can be tried again".
var (
	// ErrNotConnected: the phone is not reachable over the cable.
	ErrNotConnected = errors.New("phone not connected")
	// ErrNotTrusted: the phone is there but locked, or has not been told to
	// trust this computer.
	ErrNotTrusted = errors.New("phone is locked or does not trust this computer")
	// ErrWrongBackupPassword: the backup password did not open the backup.
	ErrWrongBackupPassword = errors.New("backup password is wrong")
	// ErrActivationLocked: Apple refused to activate the phone because it
	// is still tied to an Apple Account (Find My).
	ErrActivationLocked = errors.New("phone is activation locked")
)

// Device is everything the flow does to, or asks of, a phone.
//
// Phones and Facts only read. BackUp reads the phone and writes to this
// computer. Erase, Supervise, SuperviseAgain, RemoveSetupProfile and Restore change the phone; the flow is the only
// caller and decides when each is allowed. Every method must honour ctx:
// when it is cancelled or times out the call returns promptly with ctx.Err().
type Device interface {
	// Phones lists the phones cabled to this computer.
	Phones(ctx context.Context) ([]PhoneID, error)
	// Facts reads the phone's current facts.
	Facts(ctx context.Context, id PhoneID) (Facts, error)

	// RequestTrust makes the phone ask its owner whether to trust this
	// computer. The answer is given on the phone; Facts works once it is yes.
	RequestTrust(ctx context.Context, id PhoneID) error

	// ProtectBackups sets the password that protects this phone's backups
	// to a computer. The phone asks for its passcode to allow it.
	ProtectBackups(ctx context.Context, id PhoneID, password string) error
	// BackUp copies the phone's contents into dir, reporting progress from
	// 0 to 1. It may be called again after an interruption and carries on.
	BackUp(ctx context.Context, id PhoneID, dir string, progress func(float64)) error
	// CheckBackup confirms, without touching the phone, that the backup in
	// b is complete, belongs to that phone, and opens with password.
	CheckBackup(ctx context.Context, b LocalBackup, password string) error

	// Erase removes everything from the phone. It returns once the phone
	// has accepted the request; the phone then restarts by itself.
	Erase(ctx context.Context, id PhoneID) error
	// Supervise takes a freshly erased phone, activates it and supervises
	// it. Calling it on a phone that is already supervised is harmless.
	Supervise(ctx context.Context, id PhoneID, s Supervision) error
	// SuperviseAgain puts supervision back on a phone that has just had its
	// contents restored and is still on its setup screens. Restoring a copy
	// replaces the phone's management settings with the copy's, which hold
	// none, so the supervision set on the empty phone goes with them. It
	// changes nothing else: no language, no clock, no settings file. A phone
	// that is past its setup screens refuses, and the error says so.
	SuperviseAgain(ctx context.Context, id PhoneID, s Supervision) error
	// RemoveSetupProfile takes off the temporary settings file that
	// supervising leaves on the phone, which lets accessories connect while
	// the phone is locked. It succeeds when the file is not there, so the
	// flow calls it every time it finds the phone supervised.
	RemoveSetupProfile(ctx context.Context, id PhoneID) error
	// Restore puts the backup's contents back onto the phone, reporting
	// progress from 0 to 1. The phone restarts when it finishes.
	Restore(ctx context.Context, id PhoneID, b LocalBackup, password string, progress func(float64)) error
}
