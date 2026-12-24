// The part of Silo's Go SDK that is not generated (Developer Mode, DM7, ENG-728): signing in, tokens refreshed with
// rotation, retries that honour Retry-After, idempotency keys, paging and errors by code. The standard library only;
// Go 1.23 or later. The generator (services/gateway/sdkGo.service.ts) writes it as runtime.go beside the generated
// types and methods. Silo's CLI is built on it.
//
// The lines marked @generated are replaced when an SDK is made, with its Silo's address and its version.

package silo

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"iter"
	"math"
	mathrand "math/rand/v2"
	"net"
	"net/http"
	"net/url"
	"reflect"
	"strconv"
	"strings"
	"sync"
	"time"
)

// SiloURL is the Silo this SDK talks to unless told otherwise.
const SiloURL = "http://localhost" // @generated:url

// SDKVersion is this SDK's version.
const SDKVersion = "0.0.0" // @generated:version

var oauthPaths = struct{ Token, Revoke, Device, Authorise string }{"/api/v1/oauth/token", "/api/v1/oauth/revoke", "/api/v1/oauth/device_authorization", "/oauth/authorize/"} // @generated:oauth

// Tokens is an access token and, for a person's sign-in, the refresh token that replaces itself each time it is used.
type Tokens struct {
	AccessToken  string
	ExpiresAt    time.Time
	RefreshToken string
	Scope        string
}

// Credentials is how a client signs in: ClientCredentials, RefreshCredentials or AccessToken.
type Credentials interface{ credentials() }

// ClientCredentials is a developer credential's or an API client's id and secret, with the scopes to ask for.
type ClientCredentials struct {
	ClientID     string
	ClientSecret string
	Scopes       []string
}

// RefreshCredentials is a person's sign-in from SignInWithBrowser or SignInWithDevice.
type RefreshCredentials struct {
	RefreshToken string
	ClientID     string
	ClientSecret string
	AccessToken  string
	ExpiresAt    time.Time
}

// AccessToken is an access token you already hold (it is not renewed).
type AccessToken struct{ Token string }

func (ClientCredentials) credentials()  {}
func (RefreshCredentials) credentials() {}
func (AccessToken) credentials()        {}

// Options configure a Client.
type Options struct {
	Credentials Credentials
	// URL is the Silo's address; the one this SDK was downloaded from if empty.
	URL string
	// OnTokens is told each new token: keep the refresh token, since each one works once.
	OnTokens func(Tokens)
	// MaxRetries is how many times a request refused for load (429, 503) is sent again: 0 means 3, below 0 none.
	MaxRetries int
	// MaxRetryWait is the longest wait before sending again; a longer Retry-After ends the retries. Default a minute.
	MaxRetryWait time.Duration
	// Timeout is how long one attempt may take. Default a minute.
	Timeout    time.Duration
	HTTPClient *http.Client
	UserAgent  string
}

// Error is what Silo refused or could not do: Code names it (every code is in the ErrorCodes reference).
type Error struct {
	Status            int             `json:"-"`
	Code              string          `json:"code"`
	Category          string          `json:"category"`
	Message           string          `json:"message"`
	Retryable         *bool           `json:"retryable,omitempty"`
	RetryAfterSeconds *float64        `json:"retryAfterSeconds,omitempty"`
	Details           json.RawMessage `json:"details,omitempty"`
	Issues            json.RawMessage `json:"issues,omitempty"`
	CorrelationID     string          `json:"-"`
}

func (e *Error) Error() string { return fmt.Sprintf("silo: %s: %s", e.Code, e.Message) }

// CanRetry reports whether Silo said the request may be sent again.
func (e *Error) CanRetry() bool {
	if e.Retryable != nil {
		return *e.Retryable
	}
	return e.Status == 429 || e.Status == 503
}

// IsCode reports whether err is Silo's, with this code.
func IsCode(err error, code string) bool {
	var e *Error
	return errors.As(err, &e) && e.Code == code
}

var categories = map[int]string{400: "validation", 401: "unauthenticated", 403: "forbidden", 404: "not_found", 409: "conflict", 422: "bounds", 429: "rate_limited", 503: "unavailable", 504: "timeout"}

func newError(status int, body []byte, correlationID string) *Error {
	var wrapped struct {
		Error *Error `json:"error"`
	}
	e := &Error{}
	if json.Unmarshal(body, &wrapped) == nil && wrapped.Error != nil {
		e = wrapped.Error
	} else if len(body) > 0 {
		e.Message = string(body[:min(len(body), 300)])
	}
	e.Status = status
	e.CorrelationID = correlationID
	if e.Category == "" {
		e.Category = categories[status]
		if e.Category == "" {
			e.Category = map[bool]string{true: "internal", false: "validation"}[status >= 500]
		}
	}
	if e.Code == "" {
		e.Code = e.Category
	}
	if e.Message == "" {
		e.Message = fmt.Sprintf("Silo answered %d", status)
	}
	return e
}

// CallOption changes one call.
type CallOption func(*callOptions)

type callOptions struct {
	idempotencyKey string
	headers        map[string]string
}

// WithIdempotencyKey sends your own key, so a retry of yours returns the first result. One is made if not given.
func WithIdempotencyKey(key string) CallOption {
	return func(o *callOptions) { o.idempotencyKey = key }
}

// WithHeader sends a header with the call.
func WithHeader(name, value string) CallOption {
	return func(o *callOptions) {
		if o.headers == nil {
			o.headers = map[string]string{}
		}
		o.headers[name] = value
	}
}

type operation struct {
	name, method, path string
	keyed, signedIn    bool
	pagingNext         string
	pagingInto         string
}

// Client is Silo's API: every generated method is a call through it.
type Client struct {
	url        string
	creds      Credentials
	onTokens   func(Tokens)
	maxRetries int
	maxWait    time.Duration
	timeout    time.Duration
	http       *http.Client
	userAgent  string
	mu         sync.Mutex
	tokens     *Tokens
}

// New makes a client.
func New(options Options) *Client {
	c := &Client{
		url: strings.TrimRight(options.URL, "/"), creds: options.Credentials, onTokens: options.OnTokens, maxRetries: options.MaxRetries,
		maxWait: options.MaxRetryWait, timeout: options.Timeout, http: options.HTTPClient, userAgent: userAgentOf(options.UserAgent),
	}
	if c.url == "" {
		c.url = strings.TrimRight(SiloURL, "/")
	}
	if c.maxRetries == 0 {
		c.maxRetries = 3
	} else if c.maxRetries < 0 {
		c.maxRetries = 0
	}
	if c.maxWait == 0 {
		c.maxWait = time.Minute
	}
	if c.timeout == 0 {
		c.timeout = time.Minute
	}
	if c.http == nil {
		c.http = &http.Client{}
	}
	if r, ok := options.Credentials.(RefreshCredentials); ok && r.AccessToken != "" {
		c.tokens = &Tokens{AccessToken: r.AccessToken, ExpiresAt: r.ExpiresAt, RefreshToken: r.RefreshToken}
	}
	return c
}

func userAgentOf(given string) string {
	if given != "" {
		return given
	}
	return "silo-sdk-go/" + SDKVersion
}

// URL is the Silo the client talks to.
func (c *Client) URL() string { return c.url }

// Tokens are the tokens the client holds now, to keep between runs.
func (c *Client) Tokens() *Tokens {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.tokens == nil {
		return nil
	}
	t := *c.tokens
	return &t
}

// AccessToken is the token held while it has more than a minute left, otherwise a new one (one at a time).
func (c *Client) AccessToken(ctx context.Context, fresh bool) (string, error) {
	if a, ok := c.creds.(AccessToken); ok {
		return a.Token, nil
	}
	c.mu.Lock()
	held := c.tokens
	if !fresh && held != nil && time.Until(held.ExpiresAt) > time.Minute {
		c.mu.Unlock()
		return held.AccessToken, nil
	}
	var tokens *Tokens
	var err error
	switch creds := c.creds.(type) {
	case RefreshCredentials:
		refresh := creds.RefreshToken
		if held != nil && held.RefreshToken != "" {
			refresh = held.RefreshToken
		}
		tokens, err = tokenRequest(ctx, c.http, c.url, url.Values{"grant_type": {"refresh_token"}, "refresh_token": {refresh}}, creds.ClientID, creds.ClientSecret, c.userAgent)
		if err == nil && tokens.RefreshToken == "" {
			tokens.RefreshToken = refresh
		}
	case ClientCredentials:
		form := url.Values{"grant_type": {"client_credentials"}}
		if len(creds.Scopes) > 0 {
			form.Set("scope", strings.Join(creds.Scopes, " "))
		}
		tokens, err = tokenRequest(ctx, c.http, c.url, form, creds.ClientID, creds.ClientSecret, c.userAgent)
	default:
		err = errors.New("silo: these credentials hold no way to sign in")
	}
	if err == nil {
		c.tokens = tokens
	}
	c.mu.Unlock()
	if err != nil {
		return "", err
	}
	if c.onTokens != nil {
		c.onTokens(*tokens)
	}
	return tokens.AccessToken, nil
}

func basic(id, secret string) string {
	return "Basic " + base64.StdEncoding.EncodeToString([]byte(url.QueryEscape(id)+":"+url.QueryEscape(secret)))
}

func tokenRequest(ctx context.Context, client *http.Client, base string, form url.Values, clientID, clientSecret, userAgent string) (*Tokens, error) {
	headers := http.Header{"Content-Type": {"application/x-www-form-urlencoded"}, "Accept": {"application/json"}, "User-Agent": {userAgent}}
	if clientSecret != "" {
		headers.Set("Authorization", basic(clientID, clientSecret))
	} else {
		form.Set("client_id", clientID)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, strings.TrimRight(base, "/")+oauthPaths.Token, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header = headers
	res, err := client.Do(req)
	if err != nil {
		return nil, &Error{Code: "sdk.unreachable", Category: "source_unreachable", Message: err.Error()}
	}
	defer res.Body.Close()
	raw, _ := io.ReadAll(res.Body)
	var body struct {
		AccessToken  string  `json:"access_token"`
		ExpiresIn    float64 `json:"expires_in"`
		RefreshToken string  `json:"refresh_token"`
		Scope        string  `json:"scope"`
		Error        string  `json:"error"`
		Description  string  `json:"error_description"`
	}
	_ = json.Unmarshal(raw, &body)
	if res.StatusCode >= 300 || body.AccessToken == "" {
		code := body.Error
		if code == "" {
			code = "server_error"
		}
		e := &Error{Status: res.StatusCode, Code: "oauth." + code, Category: categories[res.StatusCode], Message: body.Description, CorrelationID: res.Header.Get("X-Correlation-Id")}
		if seconds, ok := retryAfter(res.Header.Get("Retry-After")); ok {
			e.RetryAfterSeconds = &seconds
		}
		if e.Message == "" {
			e.Message = fmt.Sprintf("the token was refused (%d)", res.StatusCode)
		}
		return nil, e
	}
	if body.ExpiresIn == 0 {
		body.ExpiresIn = 900
	}
	return &Tokens{AccessToken: body.AccessToken, ExpiresAt: time.Now().Add(time.Duration(body.ExpiresIn * float64(time.Second))), RefreshToken: body.RefreshToken, Scope: body.Scope}, nil
}

// SignOut ends a person's sign-in: its refresh token and every session from it (RFC 7009).
func (c *Client) SignOut(ctx context.Context) error {
	creds, ok := c.creds.(RefreshCredentials)
	if !ok {
		return nil
	}
	token := creds.RefreshToken
	if t := c.Tokens(); t != nil && t.RefreshToken != "" {
		token = t.RefreshToken
	}
	form := url.Values{"token": {token}, "token_type_hint": {"refresh_token"}}
	headers := http.Header{"Content-Type": {"application/x-www-form-urlencoded"}, "User-Agent": {c.userAgent}}
	if creds.ClientSecret != "" {
		headers.Set("Authorization", basic(creds.ClientID, creds.ClientSecret))
	} else {
		form.Set("client_id", creds.ClientID)
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.url+oauthPaths.Revoke, strings.NewReader(form.Encode()))
	if err != nil {
		return err
	}
	req.Header = headers
	res, err := c.http.Do(req)
	if err != nil {
		return err
	}
	res.Body.Close()
	c.mu.Lock()
	c.tokens = nil
	c.mu.Unlock()
	return nil
}

// NewIdempotencyKey is a new idempotency key.
func NewIdempotencyKey() string { return randomText(24) }

func randomText(n int) string {
	b := make([]byte, n)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

func retryAfter(header string) (float64, bool) {
	header = strings.TrimSpace(header)
	if header == "" {
		return 0, false
	}
	if seconds, err := strconv.ParseFloat(header, 64); err == nil {
		return math.Max(0, seconds), true
	}
	if at, err := http.ParseTime(header); err == nil {
		return math.Max(0, time.Until(at).Seconds()), true
	}
	return 0, false
}

func backoff(attempt int) time.Duration {
	d := math.Min(30, 0.5*math.Pow(2, float64(attempt))) * (0.75 + mathrand.Float64()/2)
	return time.Duration(d * float64(time.Second))
}

func sleep(ctx context.Context, d time.Duration) error {
	timer := time.NewTimer(d)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		return ctx.Err()
	case <-timer.C:
		return nil
	}
}

// encodeParams reads a Params struct: each field tagged silo:"<name>,path" or silo:"<name>,query", nil pointers left out.
func encodeParams(params any) (map[string]string, url.Values) {
	path, query := map[string]string{}, url.Values{}
	if params == nil {
		return path, query
	}
	v := reflect.ValueOf(params)
	for v.Kind() == reflect.Pointer {
		if v.IsNil() {
			return path, query
		}
		v = v.Elem()
	}
	t := v.Type()
	for i := 0; i < t.NumField(); i++ {
		tag := t.Field(i).Tag.Get("silo")
		name, in, _ := strings.Cut(tag, ",")
		if name == "" {
			continue
		}
		f := v.Field(i)
		if f.Kind() == reflect.Pointer || f.Kind() == reflect.Interface {
			if f.IsNil() {
				continue
			}
			f = f.Elem()
		}
		text := fmt.Sprint(f.Interface())
		if in == "path" {
			path[name] = text
		} else {
			query.Set(name, text)
		}
	}
	return path, query
}

func (c *Client) call(ctx context.Context, op operation, path map[string]string, query url.Values, body any, opts []CallOption) ([]byte, error) {
	o := callOptions{}
	for _, opt := range opts {
		opt(&o)
	}
	route := op.path
	for name, value := range path {
		route = strings.ReplaceAll(route, "{"+name+"}", url.PathEscape(value))
	}
	if strings.Contains(route, "{") {
		return nil, fmt.Errorf("silo: %s: a path parameter is missing", op.name)
	}
	target := c.url + route
	if len(query) > 0 {
		target += "?" + query.Encode()
	}
	var payload []byte
	if body != nil {
		var err error
		if payload, err = json.Marshal(body); err != nil {
			return nil, err
		}
	}
	key := ""
	if op.keyed {
		key = o.idempotencyKey
		if key == "" {
			key = NewIdempotencyKey()
		}
	}
	safe := op.method == http.MethodGet || key != ""
	refreshed := false
	for attempt := 0; ; attempt++ {
		attemptCtx, cancel := context.WithTimeout(ctx, c.timeout)
		req, err := http.NewRequestWithContext(attemptCtx, op.method, target, bytes.NewReader(payload))
		if err != nil {
			cancel()
			return nil, err
		}
		req.Header.Set("Accept", "application/json")
		req.Header.Set("User-Agent", c.userAgent)
		for name, value := range o.headers {
			req.Header.Set(name, value)
		}
		if body != nil {
			req.Header.Set("Content-Type", "application/json")
		} else {
			req.Body, req.ContentLength = http.NoBody, 0
		}
		if key != "" {
			req.Header.Set("Idempotency-Key", key)
		}
		if op.signedIn {
			token, err := c.AccessToken(ctx, false)
			if err != nil {
				cancel()
				return nil, err
			}
			req.Header.Set("Authorization", "Bearer "+token)
		}
		res, err := c.http.Do(req)
		if err != nil {
			cancel()
			if ctx.Err() != nil {
				return nil, ctx.Err()
			}
			if safe && attempt < c.maxRetries {
				if err := sleep(ctx, backoff(attempt)); err != nil {
					return nil, err
				}
				continue
			}
			return nil, &Error{Code: "sdk.unreachable", Category: "source_unreachable", Message: fmt.Sprintf("%s: Silo could not be reached (%v)", op.name, err)}
		}
		raw, readErr := io.ReadAll(res.Body)
		res.Body.Close()
		cancel()
		if readErr != nil {
			return nil, readErr
		}
		if res.StatusCode >= 200 && res.StatusCode < 300 {
			return raw, nil
		}
		refusal := newError(res.StatusCode, raw, res.Header.Get("X-Correlation-Id"))
		if _, fixed := c.creds.(AccessToken); res.StatusCode == 401 && op.signedIn && !refreshed && !fixed {
			refreshed = true
			if _, err := c.AccessToken(ctx, true); err != nil {
				return nil, err
			}
			continue
		}
		if (res.StatusCode == 429 || res.StatusCode == 503) && refusal.CanRetry() && attempt < c.maxRetries {
			wait, ok := retryAfter(res.Header.Get("Retry-After"))
			if !ok && refusal.RetryAfterSeconds != nil {
				wait, ok = *refusal.RetryAfterSeconds, true
			}
			d := backoff(attempt)
			if ok {
				d = time.Duration(wait * float64(time.Second))
			}
			if d <= c.maxWait {
				if err := sleep(ctx, d); err != nil {
					return nil, err
				}
				continue
			}
		}
		return nil, refusal
	}
}

func (c *Client) do(ctx context.Context, op operation, params any, body any, out any, opts []CallOption) error {
	path, query := encodeParams(params)
	raw, err := c.call(ctx, op, path, query, body, opts)
	if err != nil || out == nil || len(bytes.TrimSpace(raw)) == 0 {
		return err
	}
	return json.Unmarshal(raw, out)
}

// positionText is a page position as a query value: a string as it is, anything else as its JSON.
func positionText(raw json.RawMessage) string {
	var s string
	if json.Unmarshal(raw, &s) == nil {
		return s
	}
	return strings.TrimSpace(string(raw))
}

// pages calls op for each page, from the one params ask for until the last, giving each its raw answer.
func (c *Client) pages(ctx context.Context, op operation, params any, opts []CallOption, each func(raw []byte, err error) bool) {
	path, query := encodeParams(params)
	c.pagesFrom(ctx, op, path, query, opts, each)
}

// pagesFrom is pages with its parameters already encoded.
func (c *Client) pagesFrom(ctx context.Context, op operation, path map[string]string, query url.Values, opts []CallOption, each func(raw []byte, err error) bool) {
	previous := ""
	for {
		raw, err := c.call(ctx, op, path, query, nil, opts)
		if !each(raw, err) || err != nil {
			return
		}
		var fields map[string]json.RawMessage
		if json.Unmarshal(raw, &fields) != nil {
			return
		}
		next := bytes.TrimSpace(fields[op.pagingNext])
		if len(next) == 0 || string(next) == "null" || string(next) == previous {
			return
		}
		previous = string(next)
		if op.pagingInto == "query" {
			var position map[string]json.RawMessage
			if json.Unmarshal(next, &position) != nil {
				return
			}
			for name, value := range position {
				query.Set(name, positionText(value))
			}
		} else {
			query.Set(op.pagingInto, positionText(next))
		}
	}
}

// Route is one route as a program that reads the specification at run time names it (Silo's CLI does): its name,
// method and path, and whether it takes an Idempotency-Key and a token.
type Route struct {
	Name, Method, Path string
	Keyed, SignedIn    bool
}

func (r Route) operation(next, into string) operation {
	return operation{name: r.Name, method: r.Method, path: r.Path, keyed: r.Keyed, signedIn: r.SignedIn, pagingNext: next, pagingInto: into}
}

// Call calls a route as the specification describes it: path parameters, query and body as given, and the answer as
// Silo sent it. Tokens, retries and idempotency keys are as for every generated method.
func (c *Client) Call(ctx context.Context, r Route, path map[string]string, query url.Values, body any, opts ...CallOption) (json.RawMessage, error) {
	if path == nil {
		path = map[string]string{}
	}
	if query == nil {
		query = url.Values{}
	}
	return c.call(ctx, r.operation("", ""), path, query, body, opts)
}

// CallPages ranges over each page of a route that pages, from the one asked for until the last: next is the answer's
// field holding the next position, and into is "query" (the position is an object of query parameters) or the query
// parameter it is sent as.
func (c *Client) CallPages(ctx context.Context, r Route, next, into string, path map[string]string, query url.Values, opts ...CallOption) iter.Seq2[json.RawMessage, error] {
	if path == nil {
		path = map[string]string{}
	}
	q := url.Values{}
	for k, v := range query {
		q[k] = append([]string(nil), v...)
	}
	return func(yield func(json.RawMessage, error) bool) {
		c.pagesFrom(ctx, r.operation(next, into), path, q, opts, func(raw []byte, err error) bool { return yield(raw, err) })
	}
}

// MCP sends one MCP message to Silo's MCP server, as it is (JSON-RPC), and gives the reply (empty for a notification).
func (c *Client) MCP(ctx context.Context, message any) (json.RawMessage, error) {
	return c.call(ctx, operation{name: "mcp", method: http.MethodPost, path: "/api/mcp", signedIn: true}, nil, nil, message,
		[]CallOption{WithHeader("Accept", "application/json, text/event-stream"), WithHeader("Mcp-Protocol-Version", "2025-11-25")})
}

// SignedIn is a person's sign-in, ready for New(Options{Credentials: s.Credentials}), and the tokens it began with.
type SignedIn struct {
	Credentials RefreshCredentials
	Tokens      Tokens
}

func signedIn(tokens *Tokens, clientID, clientSecret string) (*SignedIn, error) {
	if tokens.RefreshToken == "" {
		return nil, &Error{Status: 400, Code: "oauth.invalid_grant", Category: "validation", Message: "the sign-in gave no refresh token"}
	}
	return &SignedIn{
		Credentials: RefreshCredentials{RefreshToken: tokens.RefreshToken, ClientID: clientID, ClientSecret: clientSecret, AccessToken: tokens.AccessToken, ExpiresAt: tokens.ExpiresAt},
		Tokens:      *tokens,
	}, nil
}

// SignIn is what every sign-in needs: your registered application's id (or Silo's CLI or MCP bridge's), its secret if
// it is confidential, the scopes, and the Silo.
type SignIn struct {
	ClientID     string
	ClientSecret string
	Scopes       []string
	URL          string
	HTTPClient   *http.Client
	UserAgent    string
}

func (s SignIn) base() string {
	if s.URL == "" {
		return strings.TrimRight(SiloURL, "/")
	}
	return strings.TrimRight(s.URL, "/")
}

func (s SignIn) client() *http.Client {
	if s.HTTPClient == nil {
		return &http.Client{Timeout: time.Minute}
	}
	return s.HTTPClient
}

// DevicePrompt is what to show the person for device sign-in: the code and where to enter it.
type DevicePrompt struct {
	UserCode                string
	VerificationURI         string
	VerificationURIComplete string
	ExpiresIn               time.Duration
}

// SignInWithDevice is device sign-in (RFC 8628): show is given a code and the page to enter it on; it waits, asking no
// more often than Silo says, until the person allows it, refuses it or the code expires.
func SignInWithDevice(ctx context.Context, s SignIn, show func(DevicePrompt) error) (*SignedIn, error) {
	form := url.Values{"client_id": {s.ClientID}}
	if len(s.Scopes) > 0 {
		form.Set("scope", strings.Join(s.Scopes, " "))
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.base()+oauthPaths.Device, strings.NewReader(form.Encode()))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
	req.Header.Set("User-Agent", userAgentOf(s.UserAgent))
	res, err := s.client().Do(req)
	if err != nil {
		return nil, err
	}
	raw, _ := io.ReadAll(res.Body)
	res.Body.Close()
	var started struct {
		DeviceCode              string `json:"device_code"`
		UserCode                string `json:"user_code"`
		VerificationURI         string `json:"verification_uri"`
		VerificationURIComplete string `json:"verification_uri_complete"`
		ExpiresIn               int    `json:"expires_in"`
		Interval                int    `json:"interval"`
		Error                   string `json:"error"`
		Description             string `json:"error_description"`
	}
	_ = json.Unmarshal(raw, &started)
	if res.StatusCode >= 300 || started.DeviceCode == "" {
		return nil, &Error{Status: res.StatusCode, Code: "oauth." + started.Error, Category: categories[res.StatusCode], Message: started.Description}
	}
	if err := show(DevicePrompt{UserCode: started.UserCode, VerificationURI: started.VerificationURI, VerificationURIComplete: started.VerificationURIComplete, ExpiresIn: time.Duration(started.ExpiresIn) * time.Second}); err != nil {
		return nil, err
	}
	interval := time.Duration(max(started.Interval, 1)) * time.Second
	if started.Interval == 0 {
		interval = 5 * time.Second
	}
	ends := time.Now().Add(time.Duration(started.ExpiresIn) * time.Second)
	for time.Now().Before(ends) {
		if err := sleep(ctx, interval); err != nil {
			return nil, err
		}
		tokens, err := tokenRequest(ctx, s.client(), s.base(), url.Values{"grant_type": {"urn:ietf:params:oauth:grant-type:device_code"}, "device_code": {started.DeviceCode}}, s.ClientID, s.ClientSecret, userAgentOf(s.UserAgent))
		if IsCode(err, "oauth.authorization_pending") {
			continue
		}
		if IsCode(err, "oauth.slow_down") {
			interval += 5 * time.Second
			continue
		}
		if err != nil {
			return nil, err
		}
		return signedIn(tokens, s.ClientID, s.ClientSecret)
	}
	return nil, &Error{Status: 400, Code: "oauth.expired_token", Category: "validation", Message: "the code expired before it was entered"}
}

// Authorisation is an authorisation request with PKCE (S256): the page to send the person to, and what redeeming its code needs.
type Authorisation struct {
	URL, Verifier, State, RedirectURI string
}

// StartAuthorisation makes an authorisation request, for a tool that handles its own redirect.
func StartAuthorisation(s SignIn, redirectURI string) Authorisation {
	verifier := randomText(32)
	sum := sha256.Sum256([]byte(verifier))
	state := randomText(16)
	q := url.Values{"response_type": {"code"}, "client_id": {s.ClientID}, "redirect_uri": {redirectURI}, "code_challenge": {base64.RawURLEncoding.EncodeToString(sum[:])},
		"code_challenge_method": {"S256"}, "state": {state}}
	if len(s.Scopes) > 0 {
		q.Set("scope", strings.Join(s.Scopes, " "))
	}
	return Authorisation{URL: s.base() + oauthPaths.Authorise + "?" + q.Encode(), Verifier: verifier, State: state, RedirectURI: redirectURI}
}

// FinishAuthorisation redeems the code from the redirect with the request StartAuthorisation made.
func FinishAuthorisation(ctx context.Context, s SignIn, a Authorisation, code string) (*SignedIn, error) {
	tokens, err := tokenRequest(ctx, s.client(), s.base(), url.Values{"grant_type": {"authorization_code"}, "code": {code}, "redirect_uri": {a.RedirectURI}, "code_verifier": {a.Verifier}},
		s.ClientID, s.ClientSecret, userAgentOf(s.UserAgent))
	if err != nil {
		return nil, err
	}
	return signedIn(tokens, s.ClientID, s.ClientSecret)
}

// BrowserSignIn is where SignInWithBrowser listens and how it shows the page.
type BrowserSignIn struct {
	// Open is given the page to show the person (open it in their browser, or print it).
	Open func(url string) error
	// Port is the loopback port; any free one if 0. RedirectPath defaults to /callback.
	Port         int
	RedirectPath string
	Timeout      time.Duration
}

// SignInWithBrowser signs a person in in their browser with PKCE: a redirect to this machine
// (http://127.0.0.1:<port><path>, which Silo allows on any port for an application registered with a loopback
// redirect), and the code redeemed when they allow it.
func SignInWithBrowser(ctx context.Context, s SignIn, b BrowserSignIn) (*SignedIn, error) {
	path := b.RedirectPath
	if path == "" {
		path = "/callback"
	}
	listener, err := net.Listen("tcp", fmt.Sprintf("127.0.0.1:%d", b.Port))
	if err != nil {
		return nil, err
	}
	type reply struct{ code, state, err string }
	replies := make(chan reply, 1)
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != path {
			http.NotFound(w, r)
			return
		}
		q := r.URL.Query()
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		if q.Get("error") == "" {
			_, _ = io.WriteString(w, "<p>Signed in to Silo. You can close this tab.</p>")
		} else {
			_, _ = io.WriteString(w, "<p>Sign-in to Silo was not completed.</p>")
		}
		select {
		case replies <- reply{q.Get("code"), q.Get("state"), q.Get("error")}:
		default:
		}
	})}
	go func() { _ = server.Serve(listener) }()
	defer server.Close()
	redirect := fmt.Sprintf("http://127.0.0.1:%d%s", listener.Addr().(*net.TCPAddr).Port, path)
	a := StartAuthorisation(s, redirect)
	if err := b.Open(a.URL); err != nil {
		return nil, err
	}
	timeout := b.Timeout
	if timeout == 0 {
		timeout = 5 * time.Minute
	}
	select {
	case <-ctx.Done():
		return nil, ctx.Err()
	case <-time.After(timeout):
		return nil, &Error{Status: 400, Code: "oauth.timeout", Category: "validation", Message: "the sign-in was not completed"}
	case r := <-replies:
		if r.err != "" || r.code == "" {
			return nil, &Error{Status: 400, Code: "oauth." + map[bool]string{true: "invalid_request", false: r.err}[r.err == ""], Category: "validation", Message: "the sign-in was not completed"}
		}
		if r.state != a.State {
			return nil, &Error{Status: 400, Code: "oauth.invalid_request", Category: "validation", Message: "the sign-in came back with another state"}
		}
		return FinishAuthorisation(ctx, s, a, r.code)
	}
}
