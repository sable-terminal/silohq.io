//go:build !windows

package private

import (
	"fmt"
	"os"
)

// MkdirAll makes dir (and its parents) for the agent alone.
func MkdirAll(dir string) error { return os.MkdirAll(dir, 0o700) }

// WriteFile writes a file only the agent may read.
func WriteFile(path string, data []byte) error { return os.WriteFile(path, data, 0o600) }

// OpenFile opens or creates a file only the agent may read (an executable keeps its mode).
func OpenFile(path string, flag int, perm os.FileMode) (*os.File, error) {
	return os.OpenFile(path, flag, perm)
}

// Check refuses a file anyone but its owner may read.
func Check(path string) error {
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if info.Mode().Perm()&0o077 != 0 {
		return fmt.Errorf("%w (%v): make it readable by the agent's user alone (chmod 600)", ErrReadableByOthers, info.Mode().Perm())
	}
	return nil
}

// Grant is Windows only: a service account's access to the agent's files.
func Grant(string, string) error { return nil }
