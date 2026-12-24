// Where sign-ins are kept (ENG-739): in a keychain where there is one, the file holding only who and where; tokens an
// older file holds moved into the keychain on the next run; an ended sign-in's item removed; the file, readable by its
// owner alone, only where there is no keychain. On macOS, the real Keychain is used for one round trip, under a service
// of the test's own that is removed afterwards.

package main

import (
	"crypto/rand"
	"encoding/hex"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// The tests never touch a person's own keychain unless they say so.
func TestMain(m *testing.M) {
	os.Setenv("SILO_KEYCHAIN", "off")
	os.Exit(m.Run())
}

type memoryStore struct{ items map[string]string }

func (memoryStore) label() string { return "the test keychain" }
func (s memoryStore) get(account string) (string, bool, error) {
	v, ok := s.items[account]
	return v, ok, nil
}
func (s memoryStore) set(account, secret string) error {
	s.items[account] = secret
	return nil
}
func (s memoryStore) remove(account string) error {
	delete(s.items, account)
	return nil
}

func withStore(t *testing.T, store secretStore) string {
	t.Helper()
	before := openStore
	openStore = func() secretStore { return store }
	t.Cleanup(func() { openStore = before })
	dir := t.TempDir()
	t.Setenv("SILO_CONFIG_DIR", dir)
	return filepath.Join(dir, "cli.json")
}

func TestSignInsAreKeptInTheKeychain(t *testing.T) {
	store := memoryStore{items: map[string]string{}}
	path := withStore(t, store)
	// A file as the CLI kept it before, its tokens in it.
	old := `{"current":"https://silo.example#o1","profiles":{
	  "https://silo.example#o1":{"url":"https://silo.example","organisationId":"o1","organisationName":"Acme","organisationSlug":"acme","refreshToken":"refresh-one","accessToken":"access-one"},
	  "https://silo.example#o2":{"url":"https://silo.example","organisationId":"o2","organisationName":"Beta","organisationSlug":"beta","refreshToken":"refresh-two"}}}`
	if err := os.WriteFile(path, []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	if strings.Contains(string(raw), "refresh-") || strings.Contains(string(raw), "access-one") || !strings.Contains(string(raw), `"keychain": true`) {
		t.Fatalf("the tokens moved out of the file: %s", raw)
	}
	if len(store.items) != 2 {
		t.Fatalf("both sign-ins are in the keychain: %v", store.items)
	}
	if c.keptIn() != "the test keychain" {
		t.Fatalf("said where: %s", c.keptIn())
	}

	// Read when needed; a renewed refresh token kept there, never in the file.
	again, err := loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	p := again.Profiles["https://silo.example#o1"]
	if p.RefreshToken != "" {
		t.Fatal("not read until it is needed")
	}
	if err := again.tokens(p); err != nil || p.RefreshToken != "refresh-one" || p.AccessToken != "access-one" {
		t.Fatalf("read from the keychain: %v %+v", err, p)
	}
	p.RefreshToken = "refresh-one-renewed"
	if err := again.save(); err != nil {
		t.Fatal(err)
	}
	kept, _ := decodeTokens(store.items["https://silo.example#o1"])
	raw, _ = os.ReadFile(path)
	if kept.RefreshToken != "refresh-one-renewed" || strings.Contains(string(raw), "renewed") {
		t.Fatalf("the renewed token kept in the keychain only: %+v %s", kept, raw)
	}

	// Signed out: its item goes.
	again.remove("https://silo.example#o2")
	if err := again.save(); err != nil {
		t.Fatal(err)
	}
	if _, still := store.items["https://silo.example#o2"]; still {
		t.Fatal("an ended sign-in's item is removed")
	}

	// Gone from the keychain: the person is asked to sign in again.
	delete(store.items, "https://silo.example#o1")
	last, _ := loadConfig()
	if err := last.tokens(last.Profiles["https://silo.example#o1"]); err == nil || !strings.Contains(err.Error(), "silo login again") {
		t.Fatalf("sign in again: %v", err)
	}
}

func TestTheFileOnlyWhereThereIsNoKeychain(t *testing.T) {
	path := withStore(t, nil)
	c, err := loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	p := &profile{URL: "https://silo.example", OrganisationID: "o1", OrganisationName: "Acme", RefreshToken: "refresh-one"}
	c.Profiles[p.key()] = p
	if err := c.save(); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(path)
	info, _ := os.Stat(path)
	if !strings.Contains(string(raw), "refresh-one") || strings.Contains(string(raw), `"keychain"`) || info.Mode().Perm() != 0o600 {
		t.Fatalf("kept in the file, readable by its owner alone: %s %v", raw, info.Mode())
	}
	if !strings.Contains(c.keptIn(), path) || !strings.Contains(c.keptIn(), "readable by you alone") {
		t.Fatalf("said where: %s", c.keptIn())
	}
}

func TestTheMacOSKeychain(t *testing.T) {
	if runtime.GOOS != "darwin" {
		t.Skip("macOS only")
	}
	suffix := make([]byte, 6)
	_, _ = rand.Read(suffix)
	service := "silo-cli-test-" + hex.EncodeToString(suffix)
	store := platformStore(service)
	if store == nil {
		t.Skip("no Keychain reachable here")
	}
	account := "https://silo.example#o1"
	t.Cleanup(func() { _ = store.remove(account) })
	secret := tokens{RefreshToken: "refresh-one", AccessToken: "access-one"}.encode()
	if err := store.set(account, secret); err != nil {
		t.Fatal(err)
	}
	if got, found, err := store.get(account); err != nil || !found || got != secret {
		t.Fatalf("read back: %v %v", found, err)
	}
	// Written again (a renewal) it is replaced, not added.
	renewed := tokens{RefreshToken: "refresh-two"}.encode()
	if err := store.set(account, renewed); err != nil {
		t.Fatal(err)
	}
	if got, _, _ := store.get(account); got != renewed {
		t.Fatal("replaced")
	}
	if err := store.remove(account); err != nil {
		t.Fatal(err)
	}
	if _, found, err := store.get(account); err != nil || found {
		t.Fatalf("removed: %v %v", found, err)
	}

	// Through the CLI's own config: the file holds no token, the Keychain does.
	t.Setenv("SILO_KEYCHAIN", "")
	t.Setenv("SILO_KEYCHAIN_SERVICE", service)
	dir := t.TempDir()
	t.Setenv("SILO_CONFIG_DIR", dir)
	c, err := loadConfig()
	if err != nil {
		t.Fatal(err)
	}
	p := &profile{URL: "https://silo.example", OrganisationID: "o1", OrganisationName: "Acme", RefreshToken: "refresh-three"}
	c.Profiles[p.key()] = p
	if err := c.save(); err != nil {
		t.Fatal(err)
	}
	raw, _ := os.ReadFile(filepath.Join(dir, "cli.json"))
	got, found, _ := store.get(account)
	kept, _ := decodeTokens(got)
	if strings.Contains(string(raw), "refresh-three") || !found || kept.RefreshToken != "refresh-three" || c.keptIn() != "the macOS Keychain" {
		t.Fatalf("in the Keychain, not the file: %s %+v %s", raw, kept, c.keptIn())
	}
}
