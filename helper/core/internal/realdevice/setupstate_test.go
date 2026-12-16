package realdevice

import (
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
