package setup

import "time"

// EventType names what an Event reports.
type EventType string

const (
	// EventPhone: the phone the flow is working with, and its facts.
	EventPhone EventType = "phone"
	// EventStepStarted and EventStepFinished bracket a step.
	EventStepStarted  EventType = "step_started"
	EventStepFinished EventType = "step_finished"
	// EventProgress: how far through a long step the flow is.
	EventProgress EventType = "progress"
	// EventPhoneRestarting: the copy is back on the phone and the phone is
	// restarting to put it in place. That takes minutes, the phone drops off
	// the cable while it does, and none of it is a problem.
	EventPhoneRestarting EventType = "phone_restarting"
	// EventPaused: the flow has stopped and says why. Running it again
	// carries on from the same place.
	EventPaused EventType = "paused"
	// EventFinished: the flow is over, with an Outcome.
	EventFinished EventType = "finished"
)

// Reason says why the flow paused. Shells map each to wording and a control.
type Reason string

const (
	// Waiting on the cable or the phone's lock screen.
	ReasonPhoneNotConnected Reason = "phone_not_connected"
	ReasonPhoneNotTrusted   Reason = "phone_not_trusted"
	ReasonMoreThanOnePhone  Reason = "more_than_one_phone"
	ReasonWrongPhone        Reason = "wrong_phone"

	// Checks that must pass before anything starts.
	ReasonManagedBySomeoneElse Reason = "managed_by_someone_else"
	ReasonPhoneNotSetUp        Reason = "phone_not_set_up"
	ReasonOSTooOld             Reason = "ios_too_old"
	// Lockdown Mode is on, by the person's own answer: an iPhone in it cannot
	// be prepared for management or enrolled.
	ReasonLockdownModeOn     Reason = "lockdown_mode_on"
	ReasonFindMyOn           Reason = "find_my_on"
	ReasonFindMyUnknown      Reason = "find_my_unknown"
	ReasonBatteryLow         Reason = "battery_low"
	ReasonCloudBackupOff     Reason = "icloud_backup_off"
	ReasonBackupNotProtected Reason = "backup_not_protected"
	ReasonComputerStorageLow Reason = "computer_storage_low"

	// Waiting for the person.
	ReasonReadyToBegin Reason = "ready_to_begin"
	// Two settings no computer can read: the person says which are on.
	ReasonAskPhoneSettings     Reason = "ask_phone_settings"
	ReasonBackupPasswordNeeded Reason = "backup_password_needed"
	ReasonBackupPasswordWrong  Reason = "backup_password_wrong"
	ReasonCloudBackupStale     Reason = "icloud_backup_stale"
	ReasonConfirmErase         Reason = "confirm_erase"
	ReasonActivationLocked     Reason = "activation_locked"
	ReasonRestoreOnPhone       Reason = "restore_on_phone"

	// Something did not work; trying again is safe.
	ReasonEraseDidNotStart Reason = "erase_did_not_start"
	ReasonStepFailed       Reason = "step_failed"
	ReasonTimedOut         Reason = "timed_out"
	ReasonInterrupted      Reason = "interrupted"
)

// Pause is why and where the flow stopped.
type Pause struct {
	Reason Reason `json:"reason"`
	Step   Step   `json:"step"`
	// Detail is for logs and support, never shown to the person as is.
	Detail string `json:"detail,omitempty"`
	// RetryAfterSeconds, when above zero, means the shell should simply run
	// the flow again after that long: the flow is waiting for something it
	// can see for itself (a cable, a finished iCloud backup).
	RetryAfterSeconds int `json:"retry_after_seconds,omitempty"`
	// NeedBytes is how much free space the computer needs, for
	// ReasonComputerStorageLow.
	NeedBytes uint64 `json:"need_bytes,omitempty"`
	// PhoneMayBeErased is true from the moment an erase has been asked of the
	// phone until the flow ends. A shell must never tell the person "nothing
	// has changed" while it is set: the phone may be empty, and its copy is
	// what matters.
	PhoneMayBeErased bool `json:"phone_may_be_erased,omitempty"`
}

// Event is one line of the flow's report. Shells render it; nothing in it
// is wording for the person.
type Event struct {
	Version  int           `json:"v"`
	Type     EventType     `json:"type"`
	At       time.Time     `json:"at"`
	Step     Step          `json:"step,omitempty"`
	Method   Method        `json:"method,omitempty"`
	Phone    *Facts        `json:"phone,omitempty"`
	Fraction *float64      `json:"fraction,omitempty"`
	Pause    *Pause        `json:"pause,omitempty"`
	Outcome  Outcome       `json:"outcome,omitempty"`
	Backup   *BackupRecord `json:"backup,omitempty"`
	// Detail, on a flow that ended with supervision lost, is what the phone
	// said when asked to take it back. For logs and support only.
	Detail string `json:"detail,omitempty"`
	// SwitchedOff is on pauses and at the end, once the person has answered.
	SwitchedOff *SwitchedOff `json:"switched_off,omitempty"`
}

// EventVersion is the version of the event format.
const EventVersion = 1
