// Where the CLI keeps its sign-ins (Developer Mode, DM8, ENG-729): one profile for each Silo and organisation signed
// in to, and which is current, in cli.json in the operating system's config folder, readable by its owner alone. Each
// sign-in's tokens are kept in the operating system's keychain (keychain.go, ENG-739, D-42 a), in the file only where
// there is none; tokens a file already holds move to the keychain the next time the CLI runs.

package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// profile is one sign-in: a person in one organisation of one Silo.
type profile struct {
	URL              string    `json:"url"`
	OrganisationID   string    `json:"organisationId"`
	OrganisationName string    `json:"organisationName"`
	OrganisationSlug string    `json:"organisationSlug"`
	Person           string    `json:"person,omitempty"`
	// The tokens, in the file only where there is no keychain; read from the keychain when needed (config.tokens).
	RefreshToken string    `json:"refreshToken,omitempty"`
	AccessToken  string    `json:"accessToken,omitempty"`
	ExpiresAt    time.Time `json:"expiresAt,omitempty"`
	Scopes       []string  `json:"scopes,omitempty"`
	// Keychain: its tokens are in the keychain, not the file.
	Keychain bool `json:"keychain,omitempty"`
	// kept is the keychain's value as last read or written, so an unchanged sign-in is not written again.
	kept string
}

func (p *profile) key() string { return strings.TrimRight(p.URL, "/") + "#" + p.OrganisationID }

type config struct {
	Current  string              `json:"current"`
	Profiles map[string]*profile `json:"profiles"`
	path     string
	// store is the keychain, or nil where there is none.
	store secretStore
	// removed are sign-ins ended in this run, whose keychain items go when it is saved.
	removed []string
}

// keptIn names where sign-ins are kept, for silo login and silo whoami.
func (c *config) keptIn() string {
	if c.store != nil {
		return c.store.label()
	}
	return c.path + " (readable by you alone)"
}

// tokens reads a sign-in's tokens from the keychain, if they are there and not yet read.
func (c *config) tokens(p *profile) error {
	if !p.Keychain || p.RefreshToken != "" {
		return nil
	}
	if c.store == nil {
		return signInNeeded{fmt.Sprintf("your sign-in to %s is in a keychain this computer cannot reach now: silo login again", p.OrganisationName)}
	}
	secret, found, err := c.store.get(p.key())
	if err != nil {
		return err
	}
	if !found {
		return signInNeeded{fmt.Sprintf("your sign-in to %s is no longer in %s: silo login again", p.OrganisationName, c.store.label())}
	}
	t, err := decodeTokens(secret)
	if err != nil {
		return signInNeeded{fmt.Sprintf("your sign-in to %s in %s cannot be read: silo login again", p.OrganisationName, c.store.label())}
	}
	p.RefreshToken, p.AccessToken, p.ExpiresAt, p.kept = t.RefreshToken, t.AccessToken, t.ExpiresAt, secret
	return nil
}

// remove ends a sign-in here: its profile now, its keychain item when the config is saved.
func (c *config) remove(key string) {
	delete(c.Profiles, key)
	c.removed = append(c.removed, key)
	if c.Current == key {
		c.Current = ""
	}
}

// configDir is SILO_CONFIG_DIR, or silo in the operating system's config folder.
func configDir() (string, error) {
	if dir := os.Getenv("SILO_CONFIG_DIR"); dir != "" {
		return dir, nil
	}
	base, err := os.UserConfigDir()
	if err != nil {
		return "", err
	}
	return filepath.Join(base, "silo"), nil
}

func loadConfig() (*config, error) {
	dir, err := configDir()
	if err != nil {
		return nil, err
	}
	c := &config{Profiles: map[string]*profile{}, path: filepath.Join(dir, "cli.json"), store: openStore()}
	raw, err := os.ReadFile(c.path)
	if errors.Is(err, os.ErrNotExist) {
		return c, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(raw, c); err != nil {
		return nil, err
	}
	if c.Profiles == nil {
		c.Profiles = map[string]*profile{}
	}
	// Tokens the file still holds move to the keychain, now there is one.
	moving := false
	for _, p := range c.Profiles {
		moving = moving || (c.store != nil && !p.Keychain && p.RefreshToken != "")
	}
	if moving {
		if err := c.save(); err != nil {
			return nil, fmt.Errorf("your sign-ins could not be moved to %s: %w", c.store.label(), err)
		}
	}
	return c, nil
}

// save keeps each sign-in's tokens in the keychain where there is one, then writes the file whole, readable by its owner
// only, so a reader never sees half of it; the keychain items of sign-ins ended in this run go.
func (c *config) save() error {
	if err := os.MkdirAll(filepath.Dir(c.path), 0o700); err != nil {
		return err
	}
	file := &config{Current: c.Current, Profiles: map[string]*profile{}}
	for key, p := range c.Profiles {
		kept := *p
		if c.store != nil && p.RefreshToken != "" {
			secret := tokens{RefreshToken: p.RefreshToken, AccessToken: p.AccessToken, ExpiresAt: p.ExpiresAt}.encode()
			if secret != p.kept {
				if err := c.store.set(key, secret); err != nil {
					return err
				}
				p.kept = secret
			}
			p.Keychain = true
		}
		if p.Keychain {
			kept.RefreshToken, kept.AccessToken, kept.ExpiresAt, kept.Keychain = "", "", time.Time{}, true
		}
		file.Profiles[key] = &kept
	}
	raw, err := json.MarshalIndent(file, "", "  ")
	if err != nil {
		return err
	}
	tmp := c.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	if err := os.Rename(tmp, c.path); err != nil {
		return err
	}
	if c.store != nil {
		for _, key := range c.removed {
			if _, still := c.Profiles[key]; !still {
				_ = c.store.remove(key)
			}
		}
	}
	c.removed = nil
	return nil
}

func (c *config) current() *profile { return c.Profiles[c.Current] }

// sorted is every profile, by organisation name.
func (c *config) sorted() []*profile {
	all := make([]*profile, 0, len(c.Profiles))
	for _, p := range c.Profiles {
		all = append(all, p)
	}
	sort.Slice(all, func(i, j int) bool {
		return strings.ToLower(all[i].OrganisationName) < strings.ToLower(all[j].OrganisationName)
	})
	return all
}

// find is the profile named by its organisation's slug, name or id.
func (c *config) find(name string) []*profile {
	var found []*profile
	for _, p := range c.sorted() {
		if strings.EqualFold(p.OrganisationSlug, name) || strings.EqualFold(p.OrganisationName, name) || p.OrganisationID == name {
			found = append(found, p)
		}
	}
	return found
}
