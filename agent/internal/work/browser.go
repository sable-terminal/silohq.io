package work

// Screen scraping (D327): browser.run runs a connection's recorded browser session for a system
// with no API, database or file to read or write, in the browser its owner installed on this host
// (configuration `browser`; without it nothing runs), as package browser describes.
//
//   - A read: the connection's sign-in steps, then its object's steps, whose records go up in
//     frames as each page is read, at most maxRows. After sign-in it sends only GET, HEAD and
//     OPTIONS requests, unless the owner lets the connection's reads post forms
//     (connections.<id>.browserReadsPost).
//   - A write: its statements, each a record's steps (the sign-in first), only on the execution
//     grant actions signed for exactly them; a grant runs once. One record's step failing stops the
//     run: it fails at that step, and those after it are not attempted.
//   - Only the origins the work names, each on a host the owner allows (configuration `targets`),
//     a host allowed by its network pinned to the addresses checked.
//   - The login is the cell's, sealed to this agent for this work, typed from the pages it is
//     opened into and wiped after; never scripted, read back or sent up.

import (
	"context"
	"encoding/json"
	"net/netip"
	"time"

	web "silohq.io/agent/internal/browser"
	"silohq.io/agent/internal/grant"
	"silohq.io/agent/internal/login"
	"silohq.io/agent/internal/protocol"
)

const (
	maxBrowserOrigins    = 10
	maxBrowserStatements = 500
	browserBatch         = 500
)

type browserRun struct {
	ConnectionID string                `json:"connectionId"`
	Origins      []string              `json:"origins"`
	SignIn       []web.Step            `json:"signIn"`
	Steps        []web.Step            `json:"steps"`
	MaxRows      int                   `json:"maxRows"`
	Credential   *protocol.SealedLogin `json:"credential"`
	Statements   json.RawMessage       `json:"statements"`
	Grant        *grant.Signed         `json:"grant"`
}

// browserStatement is one record's steps in a write; signIn marks the sign-in's, which runs first.
type browserStatement struct {
	Key    string     `json:"key"`
	SignIn bool       `json:"signIn,omitempty"`
	Steps  []web.Step `json:"steps"`
}

// Browser runs recorded browser sessions for the cell.
type Browser struct {
	runner  *web.Runner
	logins  *login.Opener
	targets login.Targets
	// Grants verifies a write's execution grant; nil, nothing is written.
	Grants *grant.Verifier
	// ReadsPost says whether the owner lets a connection's reads post forms.
	ReadsPost func(connectionID string) bool
	// Resolve finds a host's addresses; nil uses the system resolver (tests replace it).
	Resolve func(ctx context.Context, host string) ([]netip.Addr, error)
}

// NewBrowser runs sessions with runner (nil: the owner configured no browser, and nothing runs).
func NewBrowser(runner *web.Runner, logins *login.Opener, targets login.Targets) *Browser {
	return &Browser{runner: runner, logins: logins, targets: targets, Resolve: resolveHost}
}

// stepFailed is a step that did not do what it says: its index among the steps sent, and why.
func stepFailed(f *web.Failure) protocol.Error {
	index := f.Index
	e := protocol.Error{Type: "error", Category: protocol.StepFailed, Reason: f.Reason, Index: &index}
	if f.Status != 0 {
		status := f.Status
		e.HTTPStatus = &status
	}
	return e
}

// Run is browser.run.
func (b *Browser) Run(ctx context.Context, payload json.RawMessage, emit Emit) error {
	var w browserRun
	if json.Unmarshal(payload, &w) != nil || w.ConnectionID == "" || len(w.Origins) == 0 || len(w.Origins) > maxBrowserOrigins {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	write := len(w.Statements) > 0 && string(w.Statements) != "null"
	var statements []browserStatement
	if write {
		if json.Unmarshal(w.Statements, &statements) != nil || len(statements) == 0 || len(statements) > maxBrowserStatements || len(w.SignIn) > 0 || len(w.Steps) > 0 {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
		for i, st := range statements {
			place := web.PlaceWrite
			if st.SignIn {
				place = web.PlaceSignIn
			}
			if st.Key == "" || (st.SignIn && i != 0) || web.Validate(st.Steps, place) != nil {
				return emit(protocol.NewError(protocol.Integrity, ""))
			}
		}
	} else if web.Validate(w.SignIn, web.PlaceSignIn) != nil || web.Validate(w.Steps, web.PlaceRead) != nil || w.MaxRows < 1 {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	if b.runner == nil {
		return emit(protocol.Error{Type: "error", Category: protocol.SourceUnreachable, Reason: protocol.RefusedNoBrowser})
	}
	// The origins: each on a host the owner allows; every page a step loads is one of them.
	origins := make([]web.Origin, 0, len(w.Origins))
	given := map[string]bool{}
	for _, raw := range w.Origins {
		o, ok := web.ParseOrigin(raw)
		if !ok {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
		addrs, allowed := b.targets.Allow(ctx, o.Host, b.Resolve)
		if !allowed {
			return emit(protocol.Error{Type: "error", Category: protocol.TargetRefused, Reason: "target"})
		}
		o.Addrs = addrs
		origins = append(origins, o)
		given[o.Key()] = true
	}
	all := append(append([]web.Step{}, w.SignIn...), w.Steps...)
	for _, st := range statements {
		all = append(all, st.Steps...)
	}
	for _, st := range all {
		if st.Do != "goto" {
			continue
		}
		o, ok := web.OriginOfURL(st.URL)
		if !ok || !given[o.Key()] {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
	}
	if write {
		if b.Grants == nil {
			return emit(protocol.Error{Type: "error", Category: protocol.GrantRefused, Reason: "unsigned"})
		}
		if _, reason := b.Grants.Check(w.Grant, w.ConnectionID, w.Statements, len(statements)); reason != "" {
			return emit(protocol.Error{Type: "error", Category: protocol.GrantRefused, Reason: reason})
		}
	}
	// The login, where a step or an HTTP login needs it.
	var opened *login.Login
	if w.Credential != nil {
		if b.logins == nil {
			return emit(refused(login.RefusedNoKey))
		}
		l, reason := b.logins.Open(w.Credential, w.ConnectionID, protocol.WorkID(ctx), time.Now())
		if reason != "" {
			return emit(refused(reason))
		}
		opened = l
		defer opened.Zero()
	}
	session, err := b.runner.Open(ctx, origins, opened)
	if err != nil {
		if ctx.Err() != nil {
			return emit(protocol.NewError(protocol.Timeout, ""))
		}
		return emit(protocol.Error{Type: "error", Category: protocol.SourceUnreachable, Reason: protocol.RefusedBrowserFailed})
	}
	defer session.Close()
	if write {
		return b.write(ctx, session, statements, emit)
	}
	return b.read(ctx, session, w, emit)
}

func (b *Browser) read(ctx context.Context, s *web.Session, w browserRun, emit Emit) error {
	s.SetPhase(web.PhaseSignIn)
	if err := s.Run(ctx, w.SignIn, 0, func([]map[string]any) bool { return true }); err != nil {
		return emit(failureOf(err))
	}
	if b.ReadsPost != nil && b.ReadsPost(w.ConnectionID) {
		s.SetPhase(web.PhaseWrite)
	} else {
		s.SetPhase(web.PhaseRead)
	}
	count, truncated := 0, false
	var pending []map[string]any
	var sendErr error
	flush := func() bool {
		if len(pending) == 0 {
			return true
		}
		sendErr = emit(protocol.Rows{Type: "rows", Rows: pending})
		pending = nil
		return sendErr == nil
	}
	err := s.Run(ctx, w.Steps, len(w.SignIn), func(rows []map[string]any) bool {
		for _, row := range rows {
			// A downloaded file's chunk goes up on its own, and is no record (its step bounds its size).
			if _, file := row["$file"]; file {
				if !flush() {
					return false
				}
				sendErr = emit(protocol.Rows{Type: "rows", Rows: []map[string]any{row}})
				if sendErr != nil {
					return false
				}
				continue
			}
			if count == w.MaxRows {
				truncated = true
				return false
			}
			pending = append(pending, row)
			count++
			if len(pending) == browserBatch && !flush() {
				return false
			}
			// At the bound: enough (a read's limit), or the cell's bound reached; no further page is loaded.
			if count == w.MaxRows {
				truncated = true
				return false
			}
		}
		return true
	})
	if sendErr != nil {
		return sendErr
	}
	if err != nil {
		return emit(failureOf(err))
	}
	if !flush() {
		return sendErr
	}
	return emit(protocol.Done{Type: "done", RowCount: count, Truncated: truncated})
}

// write runs a write's statements in order, each record's outcome a row: applied (with what its
// read steps read, a created record's identifier among them), failed at a step, or not attempted.
func (b *Browser) write(ctx context.Context, s *web.Session, statements []browserStatement, emit Emit) error {
	s.SetPhase(web.PhaseWrite)
	base := 0
	rows := make([]map[string]any, 0, len(statements))
	stopped := false
	for _, st := range statements {
		if st.SignIn {
			if err := s.Run(ctx, st.Steps, base, func([]map[string]any) bool { return true }); err != nil {
				return emit(failureOf(err))
			}
			base += len(st.Steps)
			continue
		}
		if stopped {
			rows = append(rows, map[string]any{"key": st.Key, "outcome": "not_attempted"})
			continue
		}
		var read map[string]any
		err := s.Run(ctx, st.Steps, base, func(found []map[string]any) bool {
			if read == nil && len(found) > 0 {
				read = found[0]
			}
			return true
		})
		base += len(st.Steps)
		if err != nil {
			f, ok := err.(*web.Failure)
			if !ok {
				return emit(protocol.NewError(protocol.Internal, ""))
			}
			row := map[string]any{"key": st.Key, "outcome": "failed", "index": f.Index, "reason": f.Reason}
			if f.Status != 0 {
				row["httpStatus"] = f.Status
			}
			rows = append(rows, row)
			stopped = true
			continue
		}
		row := map[string]any{"key": st.Key, "outcome": "applied"}
		if read != nil {
			row["values"] = read
		}
		rows = append(rows, row)
	}
	if err := emit(protocol.Rows{Type: "rows", Rows: rows}); err != nil {
		return err
	}
	return emit(protocol.Done{Type: "done", RowCount: len(rows)})
}

func failureOf(err error) protocol.Error {
	if f, ok := err.(*web.Failure); ok {
		return stepFailed(f)
	}
	return protocol.NewError(protocol.Internal, "")
}

// browserOutline is browser.outline's payload (D327, limit 8): the sign-in to run first, if any,
// then the pages to outline, each a URL of the work's origins.
type browserOutline struct {
	ConnectionID string                `json:"connectionId"`
	Origins      []string              `json:"origins"`
	SignIn       []web.Step            `json:"signIn"`
	URLs         []string              `json:"urls"`
	SampleRows   int                   `json:"sampleRows"`
	Credential   *protocol.SealedLogin `json:"credential"`
}

const maxOutlinePages = 30

// Outline is browser.outline: what Silo writes a browser connector's steps from, for a system it has
// not seen. The sign-in is run as a read's is (its forms posted, at most four); the pages after it
// are only loaded (GETs), and each comes back as one row: its URL and its outline, or why not.
func (b *Browser) Outline(ctx context.Context, payload json.RawMessage, emit Emit) error {
	var w browserOutline
	if json.Unmarshal(payload, &w) != nil || w.ConnectionID == "" || len(w.Origins) == 0 || len(w.Origins) > maxBrowserOrigins ||
		len(w.URLs) == 0 || len(w.URLs) > maxOutlinePages || w.SampleRows < 0 || w.SampleRows > 20 || web.Validate(w.SignIn, web.PlaceSignIn) != nil {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	if b.runner == nil {
		return emit(protocol.Error{Type: "error", Category: protocol.SourceUnreachable, Reason: protocol.RefusedNoBrowser})
	}
	origins := make([]web.Origin, 0, len(w.Origins))
	given := map[string]bool{}
	for _, raw := range w.Origins {
		o, ok := web.ParseOrigin(raw)
		if !ok {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
		addrs, allowed := b.targets.Allow(ctx, o.Host, b.Resolve)
		if !allowed {
			return emit(protocol.Error{Type: "error", Category: protocol.TargetRefused, Reason: "target"})
		}
		o.Addrs = addrs
		origins = append(origins, o)
		given[o.Key()] = true
	}
	urls := append([]string{}, w.URLs...)
	for _, st := range w.SignIn {
		if st.Do == "goto" {
			urls = append(urls, st.URL)
		}
	}
	for _, u := range urls {
		o, ok := web.OriginOfURL(u)
		if !ok || !given[o.Key()] {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
	}
	var opened *login.Login
	if w.Credential != nil {
		if b.logins == nil {
			return emit(refused(login.RefusedNoKey))
		}
		l, reason := b.logins.Open(w.Credential, w.ConnectionID, protocol.WorkID(ctx), time.Now())
		if reason != "" {
			return emit(refused(reason))
		}
		opened = l
		defer opened.Zero()
	}
	s, err := b.runner.Open(ctx, origins, opened)
	if err != nil {
		if ctx.Err() != nil {
			return emit(protocol.NewError(protocol.Timeout, ""))
		}
		return emit(protocol.Error{Type: "error", Category: protocol.SourceUnreachable, Reason: protocol.RefusedBrowserFailed})
	}
	defer s.Close()
	s.SetPhase(web.PhaseSignIn)
	if err := s.Run(ctx, w.SignIn, 0, func([]map[string]any) bool { return true }); err != nil {
		return emit(failureOf(err))
	}
	s.SetPhase(web.PhaseRead)
	for i, u := range w.URLs {
		pageCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
		outline, f := s.Outline(pageCtx, u, w.SampleRows)
		cancel()
		row := map[string]any{"index": i, "url": u}
		if f != nil {
			failed := map[string]any{"reason": f.Reason}
			if f.Status != 0 {
				failed["httpStatus"] = f.Status
			}
			row["failure"] = failed
		} else {
			row["outline"] = outline
		}
		if err := emit(protocol.Rows{Type: "rows", Rows: []map[string]any{row}}); err != nil {
			return err
		}
		if ctx.Err() != nil {
			break
		}
	}
	return emit(protocol.Done{Type: "done", RowCount: len(w.URLs)})
}
