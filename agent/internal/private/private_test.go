package private

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

// The same tests on every platform: by mode on Linux and macOS, by access list on Windows
// (run them on a Windows host with `go test ./internal/private`).
func TestPrivateFiles(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "state", "spool")
	if err := MkdirAll(dir); err != nil {
		t.Fatal(err)
	}
	key := filepath.Join(dir, "agent.key")
	if err := WriteFile(key, []byte("secret")); err != nil {
		t.Fatal(err)
	}
	if err := Check(key); err != nil {
		t.Fatalf("a file the agent wrote is its own: %v", err)
	}
	segment := filepath.Join(dir, "0001.seg")
	f, err := OpenFile(segment, os.O_CREATE|os.O_WRONLY|os.O_EXCL, 0o600)
	if err != nil {
		t.Fatal(err)
	}
	_ = f.Close()
	if err := Check(segment); err != nil {
		t.Fatalf("a file the agent created is its own: %v", err)
	}
	// Made in the agent's directory by anyone, a file inherits the directory's restriction (Windows) or has its own mode.
	if err := Check(dir); err != nil {
		t.Fatalf("the agent's directory is its own: %v", err)
	}

	open := filepath.Join(t.TempDir(), "agent.json")
	if err := os.WriteFile(open, []byte("{}"), 0o600); err != nil {
		t.Fatal(err)
	}
	makeReadableByOthers(t, open)
	if err := Check(open); !errors.Is(err, ErrReadableByOthers) {
		t.Fatalf("a configuration others may read is refused: %v", err)
	}
}
