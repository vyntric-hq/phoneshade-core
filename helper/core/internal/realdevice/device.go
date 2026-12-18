// Package realdevice is the Device that talks to a real iPhone on a cable.
//
// It uses two tools behind the one port: go-ios (a Go library, MIT) for
// finding and reading the phone, erasing, activating and supervising it; and
// libimobiledevice's idevicebackup2 (run as a separate program) for copying
// the phone to this computer and back. Both run on macOS and Windows, which
// is what makes a Windows helper a port rather than a rewrite.
//
// Nothing in this package decides whether an operation is allowed. That is
// the flow's job (package setup); this package only carries it out.
package realdevice

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"strings"
	"time"

	"github.com/danielpaulus/go-ios/ios"
	"github.com/danielpaulus/go-ios/ios/mcinstall"
	"github.com/danielpaulus/go-ios/ios/mobileactivation"
	"github.com/google/uuid"

	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

// Device is the real phone adapter.
type Device struct {
	// BackupTool is the path to idevicebackup2.
	BackupTool string
	// Locale and Language are given to the freshly erased phone, e.g.
	// "en_US" and "en".
	Locale, Language string
	// TimeZone is given to it too, e.g. "America/Chicago". Empty leaves the
	// zone go-ios sets.
	TimeZone string
}

var _ setup.Device = (*Device)(nil)

// setupProfileID is a settings file go-ios installs while supervising, copied
// from Apple Configurator. Among harmless defaults it lets accessories connect
// while the phone is locked. The flow has it removed straight afterwards, and
// again whenever it finds the phone supervised (RemoveSetupProfile).
const setupProfileID = "com.apple.configurator.usbrestrictedmode"

// call runs a go-ios function, which takes no context, under ctx. If ctx
// ends first the function is abandoned: it may still be running in the
// background until its connection drops. The command line tool exits as soon
// as a run pauses, so an abandoned call does not outlive the pause by more
// than a moment.
func call[T any](ctx context.Context, fn func() (T, error)) (T, error) {
	type result struct {
		value T
		err   error
	}
	done := make(chan result, 1)
	go func() {
		defer func() {
			if r := recover(); r != nil {
				done <- result{err: fmt.Errorf("go-ios panicked: %v", r)}
			}
		}()
		v, err := fn()
		done <- result{v, err}
	}()
	select {
	case r := <-done:
		return r.value, r.err
	case <-ctx.Done():
		var zero T
		return zero, ctx.Err()
	}
}

func do(ctx context.Context, fn func() error) error {
	_, err := call(ctx, func() (struct{}, error) { return struct{}{}, fn() })
	return err
}

func (d *Device) Phones(ctx context.Context) ([]setup.PhoneID, error) {
	list, err := call(ctx, ios.ListDevices)
	if err != nil {
		return nil, fmt.Errorf("list phones: %w", err)
	}
	var ids []setup.PhoneID
	for _, entry := range list.DeviceList {
		// Only phones on a cable: a phone seen over Wi-Fi cannot be set up.
		if entry.Properties.ConnectionType == "USB" {
			ids = append(ids, setup.PhoneID(entry.Properties.SerialNumber))
		}
	}
	return ids, nil
}

// entry finds the cabled phone with that ID.
func entry(id setup.PhoneID) (ios.DeviceEntry, error) {
	list, err := ios.ListDevices()
	if err != nil {
		return ios.DeviceEntry{}, fmt.Errorf("list phones: %w", err)
	}
	for _, e := range list.DeviceList {
		if e.Properties.ConnectionType == "USB" && e.Properties.SerialNumber == string(id) {
			return e, nil
		}
	}
	return ios.DeviceEntry{}, setup.ErrNotConnected
}

func (d *Device) Facts(ctx context.Context, id setup.PhoneID) (setup.Facts, error) {
	return call(ctx, func() (setup.Facts, error) { return readFacts(id) })
}

func readFacts(id setup.PhoneID) (setup.Facts, error) {
	e, err := entry(id)
	if err != nil {
		return setup.Facts{}, err
	}
	conn, err := ios.ConnectLockdownWithSession(e)
	if err != nil {
		// No pairing record, a locked phone that has never been unlocked
		// since it started, or a "Trust" question not yet answered.
		return setup.Facts{}, fmt.Errorf("%w: %v", setup.ErrNotTrusted, err)
	}
	defer conn.Close()

	all, err := conn.GetValues()
	if err != nil {
		return setup.Facts{}, fmt.Errorf("read phone details: %w", err)
	}
	v := all.Value
	facts := setup.Facts{
		ID: id, Name: v.DeviceName, Model: v.ProductType, OSVersion: v.ProductVersion,
		Activated:      v.ActivationState != "" && v.ActivationState != "Unactivated",
		BatteryPercent: -1,
		FindMy:         setup.Unknown, SetupFinished: setup.Unknown,
		LocalBackupEncrypted: setup.Unknown, CloudBackupOn: setup.Unknown,
	}
	// Each of these lives in its own lockdown domain. One that the phone
	// will not give is left as "unknown" for the flow to deal with.
	domain := func(name, key string) (any, bool) {
		value, err := conn.GetValueForDomain(key, name)
		return value, err == nil && value != nil
	}
	if x, ok := domain("com.apple.fmip", "IsAssociated"); ok {
		if b, ok := x.(bool); ok {
			facts.FindMy = setup.TriOf(b)
		}
	}
	if x, ok := domain("com.apple.mobile.battery", "BatteryCurrentCapacity"); ok {
		if n, ok := x.(uint64); ok {
			facts.BatteryPercent = int(n)
		}
	}
	if total, ok := domain("com.apple.disk_usage", "TotalDataCapacity"); ok {
		if free, ok := domain("com.apple.disk_usage", "TotalDataAvailable"); ok {
			t, _ := total.(uint64)
			f, _ := free.(uint64)
			if t > f {
				facts.UsedBytes = t - f
			}
		}
	}
	if x, ok := domain("com.apple.mobile.backup", "WillEncrypt"); ok {
		if b, ok := x.(bool); ok {
			facts.LocalBackupEncrypted = setup.TriOf(b)
		}
	} else if facts.Activated {
		// The key is simply absent on a phone that has never had a backup
		// password set.
		if _, err := conn.GetValueForDomain("", "com.apple.mobile.backup"); err == nil {
			facts.LocalBackupEncrypted = setup.No
		}
	}
	if x, ok := domain("com.apple.mobile.backup", "CloudBackupEnabled"); ok {
		if b, ok := x.(bool); ok {
			facts.CloudBackupOn = setup.TriOf(b)
		}
	}
	if x, ok := domain("com.apple.mobile.backup", "LastCloudBackupDate"); ok {
		if t, ok := x.(time.Time); ok {
			facts.LastCloudBackup = t
		}
	}
	done, _ := domain("com.apple.purplebuddy", "SetupDone")
	state, _ := domain("com.apple.purplebuddy", "SetupState")
	facts.SetupFinished = setupFinished(facts.Activated, done, state)
	if facts.SetupFinished != setup.Yes {
		// Stderr only: what the phone actually said, for whoever is working
		// out why a phone in use was not recognised as one.
		slog.Warn("setup state not read as finished", "activation", v.ActivationState, "SetupDone", done, "SetupState", state)
	}

	supervised, organization, err := readSupervision(e)
	facts.Supervised, facts.Organization, err = supervisionOrNone(facts.Activated, supervised, organization, err)
	if err != nil {
		return setup.Facts{}, err
	}
	return facts, nil
}

// readSupervision asks the phone who, if anyone, supervises it.
func readSupervision(e ios.DeviceEntry) (supervised bool, organization string, err error) {
	mc, err := mcinstall.New(e)
	if err != nil {
		return false, "", fmt.Errorf("read supervision: %w", err)
	}
	defer mc.Close()
	cloud, err := mc.GetCloudConfiguration()
	if err != nil {
		return false, "", fmt.Errorf("read supervision: %w", err)
	}
	if inner, ok := cloud["CloudConfiguration"].(map[string]any); ok {
		cloud = inner
	}
	supervised, _ = cloud["IsSupervised"].(bool)
	organization, _ = cloud["OrganizationName"].(string)
	return supervised, organization, nil
}

// supervisionOrNone decides what a failed supervision read means. A phone in
// use must answer: guessing "not supervised" there could lead to erasing a
// phone somebody else manages. A phone that is not activated has just been
// erased and has no supervisor to report, and it may not offer the service
// that answers until it is activated. Failing there would strand an empty
// phone, so it counts as not supervised and the flow goes on to activate it.
func supervisionOrNone(activated, supervised bool, organization string, err error) (bool, string, error) {
	if err == nil {
		return supervised, organization, nil
	}
	if activated {
		return false, "", err
	}
	slog.Warn("supervision not readable on a phone that is not activated; taken as not supervised", "error", err)
	return false, "", nil
}

func (d *Device) RequestTrust(ctx context.Context, id setup.PhoneID) error {
	return do(ctx, func() error {
		e, err := entry(id)
		if err != nil {
			return err
		}
		// The first attempt puts the question on the phone's screen and
		// reports that it is waiting; that is the expected result.
		return ios.Pair(e)
	})
}

func (d *Device) Erase(ctx context.Context, id setup.PhoneID) error {
	return do(ctx, func() error {
		e, err := entry(id)
		if err != nil {
			return err
		}
		return mcinstall.Erase(e)
	})
}

func (d *Device) Supervise(ctx context.Context, id setup.PhoneID, s setup.Supervision) error {
	return do(ctx, func() error {
		e, err := entry(id)
		if err != nil {
			return err
		}
		if err := mobileactivation.Activate(e); err != nil {
			if looksActivationLocked(err) {
				return fmt.Errorf("%w: %v", setup.ErrActivationLocked, err)
			}
			return fmt.Errorf("activate: %w", err)
		}
		// The key that goes with this certificate could later be used to
		// act as the phone's supervisor over a cable. Phone Shade never
		// needs that, so the key is thrown away here and nobody holds it.
		cert, err := ios.CreateDERFormattedSupervisionCert()
		if err != nil {
			return fmt.Errorf("make supervision certificate: %w", err)
		}
		if err := mcinstall.Prepare(e, s.SkipPanes, cert.CertDER, s.Organization, d.Locale, d.Language); err != nil {
			return fmt.Errorf("supervise: %w", err)
		}
		// go-ios sets the phone's clock, and with it the time zone "Europe/Berlin"
		// whatever this computer's is. Set this computer's zone in its place.
		// A failure here does not fail the step: the phone is supervised by now, so
		// a retry would skip this call anyway, and the restore brings the person's
		// own setting back. Until then the phone shows Berlin's time; say so.
		if d.TimeZone != "" {
			if err := ios.SetTime(e, d.TimeZone, time.Now().Unix()); err != nil {
				fmt.Fprintf(os.Stderr, "phoneshade-setup: could not set the phone's time zone to %s, it stays Europe/Berlin until the restore: %v\n", d.TimeZone, err)
			}
		}
		return nil
	})
}

// RemoveSetupProfile removes the temporary settings file if the phone has it.
func (d *Device) RemoveSetupProfile(ctx context.Context, id setup.PhoneID) error {
	return do(ctx, func() error {
		e, err := entry(id)
		if err != nil {
			return err
		}
		mc, err := mcinstall.New(e)
		if err != nil {
			return fmt.Errorf("open the phone's settings files: %w", err)
		}
		defer mc.Close()
		profiles, listErr := mc.HandleList()
		if listErr == nil && !hasProfile(profiles, setupProfileID) {
			return nil
		}
		// When the list cannot be read, removing is tried anyway: leaving the
		// file on is the worse mistake. If that is refused too, nothing says
		// whether the file is there, and the step fails rather than guess: the
		// flow pauses, the backup is safe, and the next run asks the phone again.
		if err := mc.RemoveProfile(setupProfileID); err != nil {
			if listErr != nil {
				return fmt.Errorf("could not read the phone's settings files (%v) or remove %s: %w", listErr, setupProfileID, err)
			}
			return fmt.Errorf("remove %s: %w", setupProfileID, err)
		}
		return nil
	})
}

func hasProfile(profiles []mcinstall.ProfileInfo, id string) bool {
	for _, p := range profiles {
		if p.Identifier == id {
			return true
		}
	}
	return false
}

// looksActivationLocked guesses from Apple's activation reply whether the
// refusal was Activation Lock. Unverified against a real locked phone; when
// the guess is wrong the flow reports a plain failure that can be retried.
func looksActivationLocked(err error) bool {
	msg := strings.ToLower(err.Error())
	for _, hint := range []string{"activation lock", "activationlock", "fmip", "find my"} {
		if strings.Contains(msg, hint) {
			return true
		}
	}
	return false
}

// New returns the adapter. backupTool is the path to idevicebackup2.
func New(backupTool string) (*Device, error) {
	if _, err := os.Stat(backupTool); err != nil {
		return nil, fmt.Errorf("backup tool not found at %s: %w", backupTool, err)
	}
	locale, language := "en_US", "en"
	if lang, _, _ := strings.Cut(os.Getenv("LANG"), "."); len(lang) >= 2 && lang != "C" && lang != "POSIX" {
		locale = lang
		language, _, _ = strings.Cut(lang, "_")
	}
	return &Device{BackupTool: backupTool, Locale: locale, Language: language, TimeZone: zoneName(os.Readlink)}, nil
}

// zoneName is this computer's time zone as iOS names it ("America/Chicago"),
// read from where macOS keeps it; empty when it cannot be told.
func zoneName(readlink func(string) (string, error)) string {
	target, err := readlink("/etc/localtime")
	if err != nil {
		return ""
	}
	_, name, found := strings.Cut(target, "/zoneinfo/")
	if !found {
		return ""
	}
	return name
}

var errNoBackup = errors.New("no finished backup of this phone here")

// setupFinished is whether the phone is past its setup screens, from what its
// setup app records. Only a plain answer counts as one: SetupDone is a yes or
// a no, and so is a phone that is not activated. A SetupState this code does
// not know says nothing either way, so it is "unknown" and never "no": a wrong
// "no" turns away a phone that is in use, while "unknown" only means the
// person is asked to say when the Home Screen is back.
func setupFinished(activated bool, done, state any) setup.Tri {
	if !activated {
		return setup.No
	}
	if b, ok := done.(bool); ok {
		return setup.TriOf(b)
	}
	if s, ok := state.(string); ok && (s == "SetupDone" || s == "SetupFinished") {
		return setup.Yes
	}
	return setup.Unknown
}

// mcInstallService is the phone's service for management settings.
const mcInstallService = "com.apple.mobile.MCInstall"

// SuperviseAgain sets the phone's management configuration to "supervised by
// us" and nothing else. go-ios's Prepare does the same and then also sets the
// language, the clock and a settings file, which a phone with its owner's
// contents back must keep as they are; so the one request is sent from here.
func (d *Device) SuperviseAgain(ctx context.Context, id setup.PhoneID, s setup.Supervision) error {
	return do(ctx, func() error {
		e, err := entry(id)
		if err != nil {
			return err
		}
		// As in Supervise: the key is thrown away, so nobody can later act
		// as this phone's supervisor over a cable.
		cert, err := ios.CreateDERFormattedSupervisionCert()
		if err != nil {
			return fmt.Errorf("make supervision certificate: %w", err)
		}
		conn, err := ios.ConnectToService(e, mcInstallService)
		if err != nil {
			if strings.Contains(strings.ToLower(err.Error()), "passwordprotected") {
				return fmt.Errorf("%w: %v", setup.ErrNotTrusted, err)
			}
			return fmt.Errorf("open the phone's management settings: %w", err)
		}
		defer conn.Close()
		codec := ios.NewPlistCodec()
		ask := func(request map[string]any) error {
			name, _ := request["RequestType"].(string)
			data, err := codec.Encode(request)
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			if err := conn.Send(data); err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			reply, err := codec.Decode(conn.Reader())
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			answer, err := ios.ParsePlist(reply)
			if err != nil {
				return fmt.Errorf("%s: %w", name, err)
			}
			return refusal(name, answer)
		}
		for _, name := range []string{"Flush", "GetCloudConfiguration", "HelloHostIdentifier"} {
			if err := ask(map[string]any{"RequestType": name}); err != nil {
				return err
			}
		}
		return ask(map[string]any{
			"RequestType": "SetCloudConfiguration",
			"CloudConfiguration": map[string]any{
				"AllowPairing":               true,
				"SkipSetup":                  s.SkipPanes,
				"OrganizationName":           s.Organization,
				"OrganizationMagic":          uuid.New().String(),
				"SupervisorHostCertificates": [][]byte{cert.CertDER},
				"IsSupervised":               true,
				"IsMultiUser":                false,
			},
		})
	})
}

// refusal is nil when the phone acknowledged the request, and otherwise an
// error carrying what the phone gave as its reasons, for the log.
func refusal(name string, answer map[string]any) error {
	if status, _ := answer["Status"].(string); status == "Acknowledged" {
		return nil
	}
	var reasons []string
	chain, _ := answer["ErrorChain"].([]any)
	for _, link := range chain {
		entry, _ := link.(map[string]any)
		reasons = append(reasons, fmt.Sprintf("%v %v: %v", entry["ErrorDomain"], entry["ErrorCode"], entry["LocalizedDescription"]))
	}
	if len(reasons) == 0 {
		return fmt.Errorf("the phone refused %s (status %v)", name, answer["Status"])
	}
	return fmt.Errorf("the phone refused %s: %s", name, strings.Join(reasons, "; "))
}
