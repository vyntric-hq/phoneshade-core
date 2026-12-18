package setup

import (
	"context"
	"time"
)

// Step is a stage of the flow. A saved State names the step to run next.
type Step string

const (
	StepConnect   Step = "connect"   // find the phone and remember which one it is
	StepCheck     Step = "check"     // everything that must be true before starting
	StepBackup    Step = "backup"    // make sure a fresh copy of the phone exists
	StepErase     Step = "erase"     // erase the phone (needs the person's say-so)
	StepSupervise Step = "supervise" // activate and supervise the empty phone
	StepRestore   Step = "restore"   // put the person's things back
	StepVerify    Step = "verify"    // read back whether supervision is still on
	StepDone      Step = "done"
)

// Method is where the copy of the phone is kept while it is erased.
type Method string

const (
	// MethodICloud uses the phone's own iCloud backup; the person restores
	// it on the phone's setup screens.
	MethodICloud Method = "icloud"
	// MethodLocal copies the phone to this computer and puts it back.
	MethodLocal Method = "local"
)

// Outcome is how a finished flow ended.
type Outcome string

const (
	// OutcomeSupervised: the phone has its contents back and is supervised.
	OutcomeSupervised Outcome = "supervised"
	// OutcomeAlreadySupervised: nothing needed doing.
	OutcomeAlreadySupervised Outcome = "already_supervised"
	// OutcomeSupervisionLost: the phone has its contents back but putting
	// them back removed supervision. Nothing is missing from the phone; it
	// is where it started.
	OutcomeSupervisionLost Outcome = "supervision_lost"
)

// PhoneRecord is the phone a flow belongs to.
type PhoneRecord struct {
	ID    PhoneID `json:"id"`
	Name  string  `json:"name"`
	Model string  `json:"model"`
}

// BackupRecord is the copy the flow relies on to give everything back.
type BackupRecord struct {
	Method Method `json:"method"`
	// Local is set for MethodLocal.
	Local *LocalBackup `json:"local,omitempty"`
	// CloudBackupAt is the time iCloud last finished a backup, for MethodICloud.
	CloudBackupAt time.Time `json:"cloud_backup_at,omitzero"`
	ConfirmedAt   time.Time `json:"confirmed_at"`
}

// State is the flow's place, saved after every step. It never holds the
// backup password or the person's permission to erase: both are given again
// each time the flow runs.
type State struct {
	Version   int          `json:"version"`
	Phone     *PhoneRecord `json:"phone,omitempty"`
	Method    Method       `json:"method,omitempty"`
	Step      Step         `json:"step"`
	StartedAt time.Time    `json:"started_at"`
	UpdatedAt time.Time    `json:"updated_at"`

	// BegunAt is when the person asked for the flow to start.
	BegunAt time.Time `json:"begun_at,omitzero"`
	// FindMyOffSaidAt is when the person said Find My is off, for phones
	// where the helper cannot read it.
	FindMyOffSaidAt time.Time `json:"find_my_off_said_at,omitzero"`
	// SwitchedOff is what had to come off the phone for the setup.
	SwitchedOff SwitchedOff `json:"switched_off,omitzero"`

	Backup *BackupRecord `json:"backup,omitempty"`

	// EraseRequestedAt is written before the erase is sent, so a later run
	// knows an erase may be under way and looks at the phone to find out.
	EraseRequestedAt time.Time `json:"erase_requested_at,omitzero"`
	ErasedAt         time.Time `json:"erased_at,omitzero"`
	SupervisedAt     time.Time `json:"supervised_at,omitzero"`
	RestoredAt       time.Time `json:"restored_at,omitzero"`
	// RestartSeenAt is when the restored phone was seen to restart.
	RestartSeenAt time.Time `json:"restart_seen_at,omitzero"`

	Outcome Outcome `json:"outcome,omitempty"`
	// LostDetail is what the phone said when it would not take supervision
	// back after the restore.
	LostDetail string `json:"lost_detail,omitempty"`
}

// SwitchedOff is what had to come off the phone before the setup could run,
// kept so the end can say exactly what to switch back on. Find My is what the
// helper saw, or the person's word where it cannot be read. Stolen Device
// Protection and Lockdown Mode cannot be read from a computer at all: they
// are the person's answers.
type SwitchedOff struct {
	// AskedAt is when the person answered. Zero on a run started before the
	// question existed: such a run ends with the general reminders.
	AskedAt                time.Time `json:"asked_at,omitzero"`
	FindMy                 bool      `json:"find_my,omitempty"`
	StolenDeviceProtection bool      `json:"stolen_device_protection,omitempty"`
	LockdownMode           bool      `json:"lockdown_mode,omitempty"`
	// LockdownModeOffSaidAt is when the person said Lockdown Mode is off.
	LockdownModeOffSaidAt time.Time `json:"lockdown_mode_off_said_at,omitzero"`
}

// asked is the answers for an event, or nil when the person was never asked.
func (s SwitchedOff) asked() *SwitchedOff {
	if s.AskedAt.IsZero() {
		return nil
	}
	return &s
}

// StateVersion is the current layout of State.
const StateVersion = 1

// Store keeps the State between runs.
type Store interface {
	// Load returns the saved state; ok is false when there is none.
	Load() (st State, ok bool, err error)
	// Save replaces the saved state. It must be durable when it returns.
	Save(State) error
	// Clear forgets the saved state.
	Clear() error
}

// Clock is the flow's only source of time.
type Clock interface {
	Now() time.Time
	// Sleep waits for d or until ctx ends, whichever is first.
	Sleep(ctx context.Context, d time.Duration) error
}
