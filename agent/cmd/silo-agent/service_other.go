//go:build !windows

package main

import (
	"errors"
	"log/slog"
)

// serviceMain is Windows only: elsewhere a service manager (systemd) runs `silo-agent run`.
func serviceMain() (bool, int) { return false, 0 }

func service(*slog.Logger, []string) error {
	return errors.New("silo-agent service is for Windows; on Linux run `silo-agent run -config FILE` under systemd (see the README)")
}
