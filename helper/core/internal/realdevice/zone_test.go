package realdevice

import (
	"errors"
	"testing"
)

func TestZoneNameIsReadFromWhereMacOSKeepsIt(t *testing.T) {
	at := func(target string, err error) func(string) (string, error) {
		return func(string) (string, error) { return target, err }
	}
	if got := zoneName(at("/var/db/timezone/zoneinfo/America/Chicago", nil)); got != "America/Chicago" {
		t.Fatalf("zone %q, want America/Chicago", got)
	}
	// Unknown is said as empty, which leaves the phone's zone alone.
	if got := zoneName(at("", errors.New("not a link"))); got != "" {
		t.Fatalf("zone %q for an unreadable link", got)
	}
	if got := zoneName(at("/somewhere/else", nil)); got != "" {
		t.Fatalf("zone %q for a link outside zoneinfo", got)
	}
}
