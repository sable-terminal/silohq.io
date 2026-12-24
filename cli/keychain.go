// Where sign-ins' tokens are kept (ENG-739, D-42 a): the operating system's own credential store wherever there is one,
// the macOS Keychain, the Secret Service on Linux, Windows Credential Manager, and cli.json (readable by its owner alone)
// only where none can be reached, such as a server, a container or CI. silo login says which, and silo whoami names it.
//
// Each sign-in's tokens are one item, named by the Silo and organisation (profile.key), its value the tokens as base64
// JSON. SILO_KEYCHAIN=off keeps them in the file; SILO_KEYCHAIN_SERVICE names the items' service (silo-cli).

package main

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"time"
)

// secretStore is an operating system's credential store.
type secretStore interface {
	// label names it for people: "the macOS Keychain".
	label() string
	get(account string) (secret string, found bool, err error)
	set(account, secret string) error
	remove(account string) error
}

// tokens are what a sign-in keeps secret.
type tokens struct {
	RefreshToken string    `json:"refreshToken"`
	AccessToken  string    `json:"accessToken,omitempty"`
	ExpiresAt    time.Time `json:"expiresAt,omitempty"`
}

func (t tokens) encode() string {
	raw, _ := json.Marshal(t)
	return base64.StdEncoding.EncodeToString(raw)
}

func decodeTokens(secret string) (tokens, error) {
	var t tokens
	raw, err := base64.StdEncoding.DecodeString(secret)
	if err != nil {
		return t, err
	}
	err = json.Unmarshal(raw, &t)
	return t, err
}

// keychainService names the items: silo-cli, or SILO_KEYCHAIN_SERVICE.
func keychainService() string {
	if s := os.Getenv("SILO_KEYCHAIN_SERVICE"); s != "" {
		return s
	}
	return "silo-cli"
}

// openStore is this computer's credential store, or nil where there is none to reach (or SILO_KEYCHAIN=off). A variable,
// so the tests can give a store of their own.
var openStore = func() secretStore {
	if os.Getenv("SILO_KEYCHAIN") == "off" {
		return nil
	}
	return platformStore(keychainService())
}
