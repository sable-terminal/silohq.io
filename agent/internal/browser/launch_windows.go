//go:build windows

package browser

import (
	"errors"
	"io"
	"time"
)

// supported: not yet on Windows. The browser's pipe is its descriptors 3 and 4, which Go does not
// pass to a child on Windows; a debugging port is never used instead (any process on the host
// could reach it). A session is refused as no_browser.
const supported = false

type process struct{}

func launch(string, []string, []string) (*process, io.WriteCloser, io.ReadCloser, error) {
	return nil, nil, nil, errors.New("browser sessions do not run on Windows yet")
}

func (p *process) end(time.Duration) {}
