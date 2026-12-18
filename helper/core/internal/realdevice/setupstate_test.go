package realdevice

import (
	"errors"
	"strings"
	"testing"

	"github.com/vyntric-hq/phoneshade-core/helper/core/setup"
)

func TestSetupFinishedOnlyTakesAPlainAnswer(t *testing.T) {
	for _, c := range []struct {
		name      string
		activated bool
		done      any
		state     any
		want      setup.Tri
	}{
		{"not activated is still on its setup screens", false, true, "SetupDone", setup.No},
		{"SetupDone true", true, true, nil, setup.Yes},
		{"SetupDone false", true, false, "SetupDone", setup.No},
		{"a known finished state", true, nil, "SetupFinished", setup.Yes},
		{"a state this code does not know is not a no", true, nil, "SetupUsingAssistant", setup.Unknown},
		{"nothing readable", true, nil, nil, setup.Unknown},
	} {
		if got := setupFinished(c.activated, c.done, c.state); got != c.want {
			t.Errorf("%s: got %q, want %q", c.name, got, c.want)
		}
	}
}

func TestAFailedSupervisionReadOnlyCountsAsNoneOnAPhoneThatIsNotActivated(t *testing.T) {
	failed := errors.New("service not offered")
	if _, _, err := supervisionOrNone(true, false, "", failed); err == nil {
		t.Fatal("a phone in use that cannot say who supervises it must not be guessed at")
	}
	supervised, org, err := supervisionOrNone(false, false, "", failed)
	if err != nil || supervised || org != "" {
		t.Fatalf("an erased phone must read as not supervised, got %v %q %v", supervised, org, err)
	}
	supervised, org, err = supervisionOrNone(true, true, "Phone Shade", nil)
	if err != nil || !supervised || org != "Phone Shade" {
		t.Fatalf("a good read must pass through, got %v %q %v", supervised, org, err)
	}
}

func TestARefusalCarriesThePhonesReasons(t *testing.T) {
	if err := refusal("SetCloudConfiguration", map[string]any{"Status": "Acknowledged"}); err != nil {
		t.Fatalf("an acknowledged request is not a refusal: %v", err)
	}
	err := refusal("SetCloudConfiguration", map[string]any{"Status": "Error", "ErrorChain": []any{
		map[string]any{"ErrorDomain": "MCCloudConfigErrorDomain", "ErrorCode": uint64(33001), "LocalizedDescription": "The device is already configured."},
	}})
	if err == nil || !strings.Contains(err.Error(), "33001") || !strings.Contains(err.Error(), "already configured") {
		t.Fatalf("the reasons were lost: %v", err)
	}
	if err := refusal("Flush", map[string]any{}); err == nil {
		t.Fatal("an answer without a status is a refusal")
	}
}
