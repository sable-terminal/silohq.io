// Where the CLI keeps its sign-ins (Developer Mode, DM8, ENG-729): one profile for each Silo and organisation signed
// in to, and which is current. A file only its owner can read, in the operating system's config folder (D-42 asks
// whether the OS keychain should hold the refresh tokens instead).

package main

import (
	"encoding/json"
	"errors"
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
	RefreshToken     string    `json:"refreshToken"`
	AccessToken      string    `json:"accessToken,omitempty"`
	ExpiresAt        time.Time `json:"expiresAt,omitempty"`
	Scopes           []string  `json:"scopes,omitempty"`
}

func (p *profile) key() string { return strings.TrimRight(p.URL, "/") + "#" + p.OrganisationID }

type config struct {
	Current  string              `json:"current"`
	Profiles map[string]*profile `json:"profiles"`
	path     string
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
	c := &config{Profiles: map[string]*profile{}, path: filepath.Join(dir, "cli.json")}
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
	return c, nil
}

// save writes the file whole, readable by its owner only, so a reader never sees half of it.
func (c *config) save() error {
	if err := os.MkdirAll(filepath.Dir(c.path), 0o700); err != nil {
		return err
	}
	raw, err := json.MarshalIndent(c, "", "  ")
	if err != nil {
		return err
	}
	tmp := c.path + ".tmp"
	if err := os.WriteFile(tmp, raw, 0o600); err != nil {
		return err
	}
	return os.Rename(tmp, c.path)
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
