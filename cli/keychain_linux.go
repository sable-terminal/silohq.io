//go:build linux

// The Secret Service (GNOME Keyring, KWallet and others), through libsecret's secret-tool. A secret is written on
// stdin, never on a command line. Where there is no session bus or no secret-tool (a server, a container, CI), there is no
// keychain and the file is used.

package main

import (
	"bytes"
	"errors"
	"fmt"
	"os/exec"
	"strings"
)

type secretService struct{ service string }

func platformStore(service string) secretStore {
	if _, err := exec.LookPath("secret-tool"); err != nil {
		return nil
	}
	// Reachable: a lookup of nothing answers "not found" quietly; an unreachable service says why on stderr.
	s := secretService{service}
	if _, _, err := s.get("silo-cli-probe"); err != nil {
		return nil
	}
	return s
}

func (secretService) label() string { return "the Secret Service keyring" }

func (s secretService) get(account string) (string, bool, error) {
	cmd := exec.Command("secret-tool", "lookup", "service", s.service, "account", account)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	var exit *exec.ExitError
	if errors.As(err, &exit) && exit.ExitCode() == 1 && strings.TrimSpace(stderr.String()) == "" {
		return "", false, nil
	}
	if err != nil {
		return "", false, fmt.Errorf("the Secret Service could not be read: %v %s", err, strings.TrimSpace(stderr.String()))
	}
	return strings.TrimRight(string(out), "\n"), true, nil
}

func (s secretService) set(account, secret string) error {
	cmd := exec.Command("secret-tool", "store", "--label=Silo CLI", "service", s.service, "account", account)
	cmd.Stdin = strings.NewReader(secret)
	if out, err := cmd.CombinedOutput(); err != nil {
		return fmt.Errorf("the Secret Service could not be written: %v %s", err, strings.TrimSpace(string(out)))
	}
	return nil
}

func (s secretService) remove(account string) error {
	return exec.Command("secret-tool", "clear", "service", s.service, "account", account).Run()
}
