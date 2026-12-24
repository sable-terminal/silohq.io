// silo, Silo's command line (Developer Mode, DM8, ENG-729; docs/siloDeveloperMode.doc.md 2.10). One binary on Silo's
// Go SDK and the standard library. It signs in as the person (PKCE in their browser, or device sign-in), keeps one
// sign-in for each organisation, calls any operation the Silo describes (silo api) and has commands for what people
// do most. --output json for scripts; SILO_CLIENT_ID and SILO_CLIENT_SECRET, or SILO_TOKEN, for CI. The exit code says
// what happened.

package main

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net/url"
	"os"
	"os/exec"
	"runtime"
	"sort"
	"strings"

	silo "silohq.io/sdk/silo"
)

// version is set when a release is built (-ldflags "-X main.version=...").
var version = "1.0.0"

func userAgent() string {
	return "silo-cli/" + version + " (" + runtime.GOOS + "; " + runtime.GOARCH + ")"
}

// Exit codes: what happened.
const (
	exitOK              = 0
	exitFailed          = 1
	exitUsage           = 2
	exitUnauthenticated = 3
	exitForbidden       = 4
	exitNotFound        = 5
	exitConflict        = 6
	exitLimited         = 7
)

// usageError is a command used wrongly: exit 2, with how to use it.
type usageError struct{ message string }

func (e usageError) Error() string { return e.message }

func usage(format string, args ...any) error { return usageError{fmt.Sprintf(format, args...)} }

// signInNeeded is a run with no way to sign in: exit 3.
type signInNeeded struct{ message string }

func (e signInNeeded) Error() string { return e.message }

func exitFor(err error) int {
	var u usageError
	if errors.As(err, &u) {
		return exitUsage
	}
	var s signInNeeded
	if errors.As(err, &s) {
		return exitUnauthenticated
	}
	var e *silo.Error
	if errors.As(err, &e) {
		switch e.Category {
		case "validation", "bounds":
			return exitUsage
		case "unauthenticated":
			return exitUnauthenticated
		case "forbidden":
			return exitForbidden
		case "not_found":
			return exitNotFound
		case "conflict":
			return exitConflict
		case "rate_limited", "capacity":
			return exitLimited
		}
		switch e.Status {
		case 400, 422:
			return exitUsage
		case 401:
			return exitUnauthenticated
		case 403:
			return exitForbidden
		case 404:
			return exitNotFound
		case 409:
			return exitConflict
		case 429:
			return exitLimited
		}
	}
	return exitFailed
}

type app struct {
	in      io.Reader
	out     io.Writer
	errOut  io.Writer
	output  string
	noInput bool
	url     string
	org     string
	cfg     *config
	spec    *spec
}

func main() {
	os.Exit(run(os.Args[1:], os.Stdin, os.Stdout, os.Stderr))
}

func run(args []string, in io.Reader, out, errOut io.Writer) int {
	a := &app{in: in, out: out, errOut: errOut, output: "table"}
	rest, err := a.globals(args)
	if err == nil {
		a.cfg, err = loadConfig()
	}
	if err == nil {
		err = a.dispatch(rest)
	}
	if err == nil {
		return exitOK
	}
	a.report(err)
	return exitFor(err)
}

// report says what went wrong, with Silo's code and the request's reference where it has them.
func (a *app) report(err error) {
	var e *silo.Error
	if errors.As(err, &e) {
		fmt.Fprintf(a.errOut, "silo: %s (%s)\n", e.Message, e.Code)
		if e.CorrelationID != "" {
			fmt.Fprintf(a.errOut, "  reference: %s\n", e.CorrelationID)
		}
		if e.Code == "developer.scope_missing" {
			fmt.Fprintln(a.errOut, "  sign in again asking for that area: silo login --scope <area>:<read|write>")
		}
		return
	}
	fmt.Fprintf(a.errOut, "silo: %s\n", err)
	var u usageError
	if errors.As(err, &u) {
		fmt.Fprintln(a.errOut, "  see silo help")
	}
}

// globals takes the options every command shares from anywhere in the line.
func (a *app) globals(args []string) ([]string, error) {
	var rest []string
	for i := 0; i < len(args); i++ {
		arg := args[i]
		name, value, hasValue := strings.Cut(arg, "=")
		takes := func() (string, error) {
			if hasValue {
				return value, nil
			}
			if i+1 >= len(args) {
				return "", usage("%s needs a value", name)
			}
			i++
			return args[i], nil
		}
		switch name {
		case "-o", "--output":
			v, err := takes()
			if err != nil {
				return nil, err
			}
			if v != "json" && v != "table" {
				return nil, usage("--output is json or table")
			}
			a.output = v
		case "--json":
			a.output = "json"
		case "--no-input":
			a.noInput = true
		case "--url":
			v, err := takes()
			if err != nil {
				return nil, err
			}
			a.url = normaliseURL(v)
		case "--org":
			v, err := takes()
			if err != nil {
				return nil, err
			}
			a.org = v
		case "--":
			return append(rest, args[i+1:]...), nil
		default:
			rest = append(rest, arg)
		}
	}
	if os.Getenv("SILO_NO_INPUT") != "" || os.Getenv("CI") != "" {
		a.noInput = true
	}
	return rest, nil
}

func normaliseURL(u string) string {
	u = strings.TrimRight(strings.TrimSpace(u), "/")
	if u != "" && !strings.Contains(u, "://") {
		u = "https://" + u
	}
	return u
}

func (a *app) dispatch(args []string) error {
	if len(args) == 0 || args[0] == "help" || args[0] == "--help" || args[0] == "-h" {
		return a.help(args)
	}
	switch args[0] {
	case "login":
		return a.login(args[1:])
	case "logout":
		return a.logout(args[1:])
	case "orgs":
		return a.orgs()
	case "use":
		return a.use(args[1:])
	case "whoami":
		return a.whoami()
	case "api":
		return a.api(args[1:])
	case "version", "--version":
		fmt.Fprintf(a.out, "silo %s (Go SDK %s)\n", version, silo.SDKVersion)
		return nil
	}
	if c, ok := nouns[args[0]]; ok {
		return a.curated(args[0], c, args[1:])
	}
	return usage("there is no command %q", args[0])
}

// parsed is a command's own flags and its other words.
type parsed struct {
	flags map[string][]string
	words []string
}

func (p parsed) has(name string) bool { return len(p.flags[name]) > 0 }

func (p parsed) value(name string) string {
	if v := p.flags[name]; len(v) > 0 {
		return v[len(v)-1]
	}
	return ""
}

// parseArgs reads flags wherever they are: names maps each flag (and its short form) to whether it takes a value.
func parseArgs(args []string, names map[string]bool, aliases map[string]string) (parsed, error) {
	p := parsed{flags: map[string][]string{}}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if !strings.HasPrefix(arg, "-") || arg == "-" {
			p.words = append(p.words, arg)
			continue
		}
		name, value, hasValue := strings.Cut(arg, "=")
		if long, ok := aliases[name]; ok {
			name = long
		}
		takes, known := names[name]
		if !known {
			return p, usage("%s is not an option of this command", name)
		}
		if !takes {
			p.flags[name] = append(p.flags[name], "true")
			continue
		}
		if !hasValue {
			if i+1 >= len(args) {
				return p, usage("%s needs a value", name)
			}
			i++
			value = args[i]
		}
		p.flags[name] = append(p.flags[name], value)
	}
	return p, nil
}

// base is the Silo to talk to: --url, SILO_URL, or the current sign-in's.
func (a *app) base() string {
	if a.url != "" {
		return a.url
	}
	if u := os.Getenv("SILO_URL"); u != "" {
		return normaliseURL(u)
	}
	if p := a.profile(); p != nil {
		return p.URL
	}
	return ""
}

// profile is the sign-in this run uses: --org's, or the current one.
func (a *app) profile() *profile {
	if a.org != "" {
		for _, p := range a.cfg.find(a.org) {
			if a.url == "" || p.URL == a.url {
				return p
			}
		}
		return nil
	}
	return a.cfg.current()
}

// fromEnvironment: this run uses CI's credentials, not a person's sign-in.
func fromEnvironment() bool {
	return (os.Getenv("SILO_CLIENT_ID") != "" && os.Getenv("SILO_CLIENT_SECRET") != "") || os.Getenv("SILO_TOKEN") != ""
}

// client is a client for this run: CI's credentials from the environment, or the person's sign-in, whose tokens are
// kept the moment they change, since each refresh token works once.
func (a *app) client() (*silo.Client, error) {
	base := a.base()
	options := silo.Options{URL: base, UserAgent: userAgent()}
	id, secret, token := os.Getenv("SILO_CLIENT_ID"), os.Getenv("SILO_CLIENT_SECRET"), os.Getenv("SILO_TOKEN")
	switch {
	case id != "" && secret != "":
		options.Credentials = silo.ClientCredentials{ClientID: id, ClientSecret: secret}
	case token != "":
		options.Credentials = silo.AccessToken{Token: token}
	default:
		p := a.profile()
		if p == nil {
			if a.org != "" {
				return nil, signInNeeded{fmt.Sprintf("not signed in to %s: silo orgs lists where you are, silo login signs in", a.org)}
			}
			return nil, signInNeeded{"not signed in: run silo login <your Silo's address>, or set SILO_CLIENT_ID and SILO_CLIENT_SECRET"}
		}
		if err := a.cfg.tokens(p); err != nil {
			return nil, err
		}
		options.URL = p.URL
		options.Credentials = silo.RefreshCredentials{RefreshToken: p.RefreshToken, ClientID: "silo-cli", AccessToken: p.AccessToken, ExpiresAt: p.ExpiresAt}
		options.OnTokens = func(t silo.Tokens) {
			p.AccessToken, p.ExpiresAt = t.AccessToken, t.ExpiresAt
			if t.RefreshToken != "" {
				p.RefreshToken = t.RefreshToken
			}
			if err := a.cfg.save(); err != nil {
				fmt.Fprintf(a.errOut, "silo: your sign-in was renewed but could not be kept (%v): sign in again next time\n", err)
			}
		}
	}
	if options.URL == "" {
		return nil, signInNeeded{"which Silo? set SILO_URL or pass --url"}
	}
	return silo.New(options), nil
}

// call runs one operation: values fill its path and query, and the rest its body, merged over body if one is given.
func (a *app) call(ctx context.Context, o *op, values map[string]any, body map[string]any, key string) ([]byte, error) {
	c, err := a.client()
	if err != nil {
		return nil, err
	}
	path, query, merged, err := split(o, values, body)
	if err != nil {
		return nil, err
	}
	var opts []silo.CallOption
	if key != "" {
		opts = append(opts, silo.WithIdempotencyKey(key))
	}
	var payload any
	if merged != nil {
		payload = merged
	} else if o.HasBody && (o.Method == "POST" || o.Method == "PUT" || o.Method == "PATCH") {
		payload = map[string]any{}
	}
	return c.Call(ctx, route(o), path, query, payload, opts...)
}

func route(o *op) silo.Route {
	return silo.Route{Name: o.Name, Method: o.Method, Path: o.Path, Keyed: o.Keyed, SignedIn: o.SignedIn}
}

// split sorts values into an operation's path parameters, its query and its body.
func split(o *op, values map[string]any, body map[string]any) (map[string]string, url.Values, map[string]any, error) {
	path, query := map[string]string{}, url.Values{}
	inPath, inQuery := map[string]bool{}, map[string]bool{}
	for _, p := range o.PathParams {
		inPath[p] = true
	}
	for _, q := range o.Query {
		inQuery[q] = true
	}
	merged := body
	for k, v := range values {
		switch {
		case inPath[k]:
			path[k] = queryText(v)
		case inQuery[k]:
			query.Set(k, queryText(v))
		default:
			if !o.HasBody {
				return nil, nil, nil, usage("%s takes no %s (it takes %s)", o.Name, k, strings.Join(append(append([]string{}, o.PathParams...), o.Query...), ", "))
			}
			if merged == nil {
				merged = map[string]any{}
			}
			setPath(merged, k, v)
		}
	}
	for _, p := range o.PathParams {
		if _, ok := path[p]; !ok {
			return nil, nil, nil, usage("%s needs %s", o.Name, p)
		}
	}
	return path, query, merged, nil
}

func queryText(v any) string {
	switch x := v.(type) {
	case nil:
		return ""
	case string:
		return x
	case bool:
		if x {
			return "true"
		}
		return "false"
	}
	return fmt.Sprint(v)
}

// setPath sets a dotted key in a body: filter.risk=high is {"filter": {"risk": "high"}}.
func setPath(body map[string]any, key string, v any) {
	parts := strings.Split(key, ".")
	for _, part := range parts[:len(parts)-1] {
		next, ok := body[part].(map[string]any)
		if !ok {
			next = map[string]any{}
			body[part] = next
		}
		body = next
	}
	body[parts[len(parts)-1]] = v
}

func openBrowser(u string) error {
	switch runtime.GOOS {
	case "darwin":
		return exec.Command("open", u).Start()
	case "windows":
		return exec.Command("rundll32", "url.dll,FileProtocolHandler", u).Start()
	default:
		return exec.Command("xdg-open", u).Start()
	}
}

func (a *app) help(args []string) error {
	if len(args) > 1 {
		if c, ok := nouns[args[1]]; ok {
			fmt.Fprintf(a.out, "silo %s: %s\n\n", args[1], c.about)
			verbs := make([]string, 0, len(c.verbs))
			for v := range c.verbs {
				verbs = append(verbs, v)
			}
			sort.Strings(verbs)
			for _, v := range verbs {
				shown := make([]string, len(c.verbs[v].args))
				for i, arg := range c.verbs[v].args {
					shown[i] = "<" + strings.Trim(arg, "<>") + ">"
				}
				fmt.Fprintf(a.out, "  silo %s %-30s %s\n", args[1], strings.TrimSpace(v+" "+strings.Join(shown, " ")), c.verbs[v].about)
			}
			return nil
		}
	}
	fmt.Fprint(a.out, `silo: Silo from the command line, as you, doing only what you can do in Silo.

Signing in
  silo login <address>        sign in in your browser (--device for a code to enter instead; --scope to ask for less)
  silo orgs                   the organisations you are signed in to; * marks the one in use
  silo use <organisation>     use another of them (by its name or short name)
  silo whoami                 who you are signed in as, and what this sign-in may do
  silo logout                 sign out (--all for every organisation)

Any operation
  silo api <operation> [-f key=value] [-F key=value] [--input file.json] [--paginate]
  silo api --list [words]     every operation this Silo has, or those whose name or path has the words
  silo api --describe <operation>

`)
	names := make([]string, 0, len(nouns))
	for n := range nouns {
		names = append(names, n)
	}
	sort.Strings(names)
	fmt.Fprintln(a.out, "What people do most (silo help <command> for each)")
	for _, n := range names {
		fmt.Fprintf(a.out, "  silo %-22s %s\n", n, nouns[n].about)
	}
	fmt.Fprint(a.out, `
Everywhere
  -o, --output json|table     JSON as Silo sends it, or tables (the default)
  --org <organisation>        use another organisation for this command
  --url <address>             the Silo to use (or SILO_URL)
  --no-input                  never ask (also when CI is set)
In CI set SILO_CLIENT_ID and SILO_CLIENT_SECRET (a developer credential or an API client), or SILO_TOKEN.
Sign-ins are kept in this computer's keychain, or in a file readable by you alone where there is none (SILO_KEYCHAIN=off
to keep them in the file).

Exit codes: 0 done, 1 failed, 2 used wrongly or refused as invalid, 3 not signed in, 4 not permitted, 5 not found,
6 in conflict, 7 limited (too many requests, or over a budget).

For your organisation's own use: silo lets your organisation's people, scripts and internal tools work with your Silo.
It does not grant permission to build products or services for others on Silo, or to resell, redistribute or
white-label it.
`)
	return nil
}
