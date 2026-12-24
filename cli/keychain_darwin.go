//go:build darwin

// The macOS Keychain, through the system's security tool. A secret is written through security's interactive mode on
// stdin, never on a command line another process could read.

package main

import (
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

type macKeychain struct{ service string }

func platformStore(service string) secretStore {
	if _, err := exec.LookPath("security"); err != nil {
		return nil
	}
	// A keychain to write to: none in a session with no user keychain (a daemon, some CI runners).
	if err := exec.Command("security", "default-keychain").Run(); err != nil {
		return nil
	}
	return macKeychain{service}
}

func (macKeychain) label() string { return "the macOS Keychain" }

func (k macKeychain) get(account string) (string, bool, error) {
	out, err := exec.Command("security", "find-generic-password", "-s", k.service, "-a", account, "-w").Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 44 {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("the macOS Keychain could not be read: %w", err)
	}
	return strings.TrimRight(string(out), "\n"), true, nil
}

func (k macKeychain) set(account, secret string) error {
	cmd := exec.Command("security", "-i")
	cmd.Stdin = strings.NewReader(fmt.Sprintf("add-generic-password -U -s %q -a %q -l %q -w %q\n", k.service, account, "Silo CLI", secret))
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("the macOS Keychain could not be written: %v %s", err, strings.TrimSpace(string(out)))
	}
	// The interactive mode reports a refusal on its output, not its exit code: read it back.
	if got, found, err := k.get(account); err != nil || !found || got != secret {
		return errors.New("the macOS Keychain did not keep the sign-in")
	}
	return nil
}

func (k macKeychain) remove(account string) error {
	err := exec.Command("security", "delete-generic-password", "-s", k.service, "-a", account).Run()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 44 {
		return nil
	}
	return err
}
