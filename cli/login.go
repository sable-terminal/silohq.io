// Signing in (DM8, ENG-729): silo login signs the person in as Silo's own CLI (the first-party public client
// silo-cli, PKCE in their browser with a loopback redirect, or device sign-in), asks the Silo who that is, and keeps
// the sign-in for that organisation. A token is for one organisation, so each organisation is its own sign-in: silo orgs
// lists them, silo use picks one, silo logout ends one.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"text/tabwriter"
	"time"

	silo "silohq.io/sdk/silo"
)

const cliClient = "silo-cli"

// identity is who a token is, as readDeveloperIdentity says.
type identity struct {
	MembershipID     string   `json:"membershipId"`
	DisplayName      string   `json:"displayName"`
	Email            string   `json:"email"`
	OrganisationID   string   `json:"organisationId"`
	OrganisationName string   `json:"organisationName"`
	OrganisationSlug string   `json:"organisationSlug"`
	Kind             string   `json:"kind"`
	Scopes           []string `json:"scopes"`
	ExpiresAt        string   `json:"expiresAt"`
}

var identityRoute = silo.Route{Name: "readDeveloperIdentity", Method: "GET", Path: "/api/v1/developer/identity", SignedIn: true}

func whoIs(ctx context.Context, c *silo.Client) (*identity, []byte, error) {
	raw, err := c.Call(ctx, identityRoute, nil, nil, nil)
	if err != nil {
		return nil, nil, err
	}
	var who identity
	if err := json.Unmarshal(raw, &who); err != nil {
		return nil, nil, err
	}
	return &who, raw, nil
}

func (a *app) login(args []string) error {
	p, err := parseArgs(args, map[string]bool{"--device": false, "--no-browser": false, "--scope": true}, map[string]string{"-s": "--scope"})
	if err != nil {
		return err
	}
	base := a.url
	if len(p.words) > 0 {
		base = normaliseURL(p.words[0])
	}
	if base == "" {
		base = a.base()
	}
	if base == "" {
		return usage("which Silo? silo login <its address>, as Developer › Credentials and tools shows it")
	}
	var scopes []string
	for _, s := range p.flags["--scope"] {
		scopes = append(scopes, strings.Split(s, ",")...)
	}
	ctx := context.Background()
	sign := silo.SignIn{ClientID: cliClient, Scopes: scopes, URL: base, UserAgent: userAgent()}
	var signed *silo.SignedIn
	if p.has("--device") {
		signed, err = silo.SignInWithDevice(ctx, sign, func(d silo.DevicePrompt) error {
			fmt.Fprintf(a.errOut, "To sign in, go to %s and enter the code\n\n    %s\n\n", d.VerificationURI, d.UserCode)
			if d.VerificationURIComplete != "" {
				fmt.Fprintf(a.errOut, "(or open %s)\n", d.VerificationURIComplete)
			}
			fmt.Fprintln(a.errOut, "Waiting for you to allow it…")
			return nil
		})
	} else {
		if a.noInput {
			return usage("signing in needs you: run silo login without --no-input, or set SILO_CLIENT_ID and SILO_CLIENT_SECRET")
		}
		signed, err = silo.SignInWithBrowser(ctx, sign, silo.BrowserSignIn{Open: func(u string) error {
			fmt.Fprintf(a.errOut, "Opening Silo in your browser to sign in. If it does not open, go to:\n\n    %s\n\nWaiting for you to allow it…\n", u)
			if !p.has("--no-browser") {
				_ = openBrowser(u)
			}
			return nil
		}})
	}
	if err != nil {
		return err
	}
	held := signed.Credentials
	client := silo.New(silo.Options{URL: base, UserAgent: userAgent(), Credentials: held, OnTokens: func(t silo.Tokens) {
		held.AccessToken, held.ExpiresAt = t.AccessToken, t.ExpiresAt
		if t.RefreshToken != "" {
			held.RefreshToken = t.RefreshToken
		}
	}})
	who, _, err := whoIs(ctx, client)
	if err != nil {
		return fmt.Errorf("signed in, but %s would not say who you are: %w", base, err)
	}
	prof := &profile{
		URL: base, OrganisationID: who.OrganisationID, OrganisationName: who.OrganisationName, OrganisationSlug: who.OrganisationSlug,
		Person: who.DisplayName, RefreshToken: held.RefreshToken, AccessToken: held.AccessToken, ExpiresAt: held.ExpiresAt, Scopes: who.Scopes,
	}
	if old, ok := a.cfg.Profiles[prof.key()]; ok && a.cfg.tokens(old) == nil && old.RefreshToken != prof.RefreshToken {
		// The sign-in it replaces is ended, so no refresh token is left unused.
		_ = silo.New(silo.Options{URL: old.URL, UserAgent: userAgent(), Credentials: silo.RefreshCredentials{RefreshToken: old.RefreshToken, ClientID: cliClient}}).SignOut(ctx)
	}
	a.cfg.Profiles[prof.key()] = prof
	a.cfg.Current = prof.key()
	if err := a.cfg.save(); err != nil {
		return fmt.Errorf("signed in, but the sign-in could not be kept: %w", err)
	}
	fmt.Fprintf(a.out, "Signed in to %s as %s.\n", who.OrganisationName, who.DisplayName)
	if a.cfg.store == nil {
		fmt.Fprintf(a.out, "No keychain could be reached here, so the sign-in is kept in %s.\n", a.cfg.keptIn())
	} else {
		fmt.Fprintf(a.out, "Your sign-in is kept in %s.\n", a.cfg.keptIn())
	}
	return nil
}

func (a *app) logout(args []string) error {
	p, err := parseArgs(args, map[string]bool{"--all": false}, nil)
	if err != nil {
		return err
	}
	var ending []*profile
	if p.has("--all") {
		ending = a.cfg.sorted()
	} else if cur := a.profile(); cur != nil {
		ending = []*profile{cur}
	}
	if len(ending) == 0 {
		fmt.Fprintln(a.out, "Not signed in.")
		return nil
	}
	ctx := context.Background()
	for _, prof := range ending {
		_ = a.cfg.tokens(prof)
		c := silo.New(silo.Options{URL: prof.URL, UserAgent: userAgent(), Credentials: silo.RefreshCredentials{RefreshToken: prof.RefreshToken, ClientID: cliClient}})
		if err := c.SignOut(ctx); err != nil {
			fmt.Fprintf(a.errOut, "silo: %s could not be told (%v); the sign-in ends on its own within 30 days unused\n", prof.URL, err)
		}
		a.cfg.remove(prof.key())
		fmt.Fprintf(a.out, "Signed out of %s.\n", prof.OrganisationName)
	}
	if a.cfg.Current == "" {
		if rest := a.cfg.sorted(); len(rest) > 0 {
			a.cfg.Current = rest[0].key()
			fmt.Fprintf(a.out, "Now using %s.\n", rest[0].OrganisationName)
		}
	}
	return a.cfg.save()
}

func (a *app) orgs() error {
	all := a.cfg.sorted()
	if a.output == "json" {
		type shown struct {
			Current          bool      `json:"current"`
			URL              string    `json:"url"`
			OrganisationID   string    `json:"organisationId"`
			OrganisationName string    `json:"organisationName"`
			OrganisationSlug string    `json:"organisationSlug"`
			Person           string    `json:"person"`
			Scopes           []string  `json:"scopes"`
			ExpiresAt        time.Time `json:"accessExpiresAt"`
		}
		list := make([]shown, 0, len(all))
		for _, p := range all {
			list = append(list, shown{p.key() == a.cfg.Current, p.URL, p.OrganisationID, p.OrganisationName, p.OrganisationSlug, p.Person, p.Scopes, p.ExpiresAt})
		}
		raw, _ := json.MarshalIndent(list, "", "  ")
		_, err := fmt.Fprintln(a.out, string(raw))
		return err
	}
	if len(all) == 0 {
		fmt.Fprintln(a.out, "Not signed in to any organisation: silo login <your Silo's address>")
		return nil
	}
	tw := tabwriter.NewWriter(a.out, 0, 4, 2, ' ', 0)
	fmt.Fprintln(tw, "\tORGANISATION\tSHORT NAME\tSILO\tYOU")
	for _, p := range all {
		mark := ""
		if p.key() == a.cfg.Current {
			mark = "*"
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\t%s\n", mark, p.OrganisationName, p.OrganisationSlug, p.URL, p.Person)
	}
	return tw.Flush()
}

func (a *app) use(args []string) error {
	if len(args) != 1 {
		return usage("silo use <organisation>: one of silo orgs")
	}
	found := a.cfg.find(args[0])
	if a.url != "" {
		var same []*profile
		for _, p := range found {
			if p.URL == a.url {
				same = append(same, p)
			}
		}
		found = same
	}
	switch len(found) {
	case 0:
		return signInNeeded{fmt.Sprintf("not signed in to %s: silo login <its Silo's address> while you are in it", args[0])}
	case 1:
		a.cfg.Current = found[0].key()
		if err := a.cfg.save(); err != nil {
			return err
		}
		fmt.Fprintf(a.out, "Using %s.\n", found[0].OrganisationName)
		return nil
	}
	return usage("%s is in more than one Silo: add --url", args[0])
}

func (a *app) whoami() error {
	c, err := a.client()
	if err != nil {
		return err
	}
	_, raw, err := whoIs(context.Background(), c)
	if err != nil {
		return err
	}
	// A person's sign-in here says where it is kept (ENG-739); CI's credentials are the environment's.
	if !fromEnvironment() {
		var fields map[string]any
		if json.Unmarshal(raw, &fields) == nil {
			fields["keptIn"] = a.cfg.keptIn()
			if again, err := json.Marshal(fields); err == nil {
				raw = again
			}
		}
	}
	return a.show(raw, "", nil)
}
