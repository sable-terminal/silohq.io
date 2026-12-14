package browser

// The steps a run is made of (D327), recorded by a person or written by the AI FDE and kept in
// the connection's manifest, versioned and approved with it; the cell fills in their values
// before it sends them (everything but the login, which only this agent opens).
//
//	goto    url                      load a page of the run's origins
//	fill    selector, value | login  type into a field (login: username or password)
//	click   selector                 click it, as a person's click is
//	select  selector, value | label  choose a list's option
//	check   selector, checked        tick or clear a box
//	press   key                      Enter, Tab, Escape, the arrows, Page Up and Down...
//	wait    selector | text, gone    until it shows (or has gone)
//	expect  selector | text, gone    it shows now (after waiting): a write's proof, or the run fails
//	dialog  answer                   how the dialogs after it are answered: accept or dismiss
//	table   selector, columns, next  an HTML table's rows, each field from a column by its header
//	list    selector, fields, next   repeated elements' records, each field from an element in it
//	read    selector, field          one value, merged into every record (or the record, alone)
//
// selector is CSS; text narrows it to elements whose text contains it; frame names a same-origin
// frame the selector is in. An action waits until its element is there, visible, enabled and not
// covered, up to its timeout. A failure is the step's index and a reason, never the page's text.

import (
	"context"
	"errors"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"
)

// Reasons a step fails.
const (
	ReasonNotFound    = "not_found"      // the element did not show in time
	ReasonNotVisible  = "not_visible"    // it is there, never visible
	ReasonDisabled    = "disabled"       // it is there, never enabled
	ReasonCovered     = "covered"        // another element stays over it
	ReasonNotEditable = "not_editable"   // not a field that is typed into (or chosen from)
	ReasonOption      = "option_missing" // the list has no such option
	ReasonNotChecked  = "not_checked"    // the box did not take the state
	ReasonColumn      = "column_missing" // the table has no column of that header
	ReasonSelector    = "selector"       // the CSS selector is not valid
	ReasonExpectation = "expectation"    // an expect step's element or text did not show
	ReasonNavigation  = "navigation"     // the page did not load (the browser's error page)
	ReasonHTTPStatus  = "http_status"    // the system answered with an HTTP error
	ReasonBlocked     = "blocked"        // somewhere the run was not given, or a guard not set
	ReasonReadOnly    = "read_only"      // a read tried to send a form
	ReasonLogin       = "login"          // the system asked for its HTTP login again
	ReasonUnchanged   = "page_unchanged" // a next page did not change the records
	ReasonTooLarge    = "too_large"      // a value over the bound
	ReasonCrashed     = "crashed"        // the page crashed
	ReasonTimeout     = "timeout"        // the run's time ran out
)

// Column is one field's source: a table's column (its header text, or #n) or, in a list, an
// element within each record; its text, or an attribute (href and src read as absolute URLs).
type Column struct {
	Column    string `json:"column,omitempty"`
	Selector  string `json:"selector,omitempty"`
	Attribute string `json:"attribute,omitempty"`
}

// Next is a pager: after each page's records, its control is clicked until it is gone or disabled.
type Next struct {
	Selector string `json:"selector"`
	Text     string `json:"text,omitempty"`
	MaxPages int    `json:"maxPages,omitempty"`
}

// Step is one step, as the cell sends it.
type Step struct {
	Do        string            `json:"do"`
	URL       string            `json:"url,omitempty"`
	Selector  string            `json:"selector,omitempty"`
	Frame     string            `json:"frame,omitempty"`
	Text      string            `json:"text,omitempty"`
	Value     *string           `json:"value,omitempty"`
	Label     string            `json:"label,omitempty"`
	Login     string            `json:"login,omitempty"`
	Checked   *bool             `json:"checked,omitempty"`
	Key       string            `json:"key,omitempty"`
	Gone      bool              `json:"gone,omitempty"`
	Answer    string            `json:"answer,omitempty"`
	Columns   map[string]Column `json:"columns,omitempty"`
	HeaderRow int               `json:"headerRow,omitempty"`
	Fields    map[string]Column `json:"fields,omitempty"`
	Field     string            `json:"field,omitempty"`
	Attribute string            `json:"attribute,omitempty"`
	Optional  bool              `json:"optional,omitempty"`
	Next      *Next             `json:"next,omitempty"`
	TimeoutMs int               `json:"timeoutMs,omitempty"`
}

const (
	MaxSteps        = 200
	maxText         = 1_000
	maxValue        = 65_536
	maxColumns      = 200
	defaultTimeout  = 15 * time.Second
	defaultMaxPages = 50
	maxPages        = 1_000
)

var (
	fieldName = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]{0,62}$`)
	attrName  = regexp.MustCompile(`^[A-Za-z_:][-A-Za-z0-9_:.]{0,63}$`)
	columnRef = regexp.MustCompile(`^#[1-9][0-9]{0,2}$`)
)

// Validate checks a run's steps: what each needs and its bounds. extract says whether records may
// be read (a sign-in's steps may not).
func Validate(steps []Step, extract bool) error {
	if len(steps) > MaxSteps {
		return errors.New("too many steps")
	}
	short := func(s string) bool { return utf8.ValidString(s) && len(s) <= maxText && !strings.ContainsRune(s, 0) }
	for _, st := range steps {
		if !short(st.Selector) || !short(st.Frame) || !short(st.Text) || !short(st.Label) {
			return errors.New("a step's selector or text is over the bound")
		}
		if st.Value != nil && (len(*st.Value) > maxValue || !utf8.ValidString(*st.Value)) {
			return errors.New("a step's value is over the bound")
		}
		if st.TimeoutMs != 0 && (st.TimeoutMs < 100 || st.TimeoutMs > 120_000) {
			return errors.New("a step's timeout is 100 ms to 2 minutes")
		}
		if st.Attribute != "" && !attrName.MatchString(st.Attribute) {
			return errors.New("an attribute is a name")
		}
		switch st.Do {
		case "goto":
			if st.URL == "" || len(st.URL) > 8_192 {
				return errors.New("goto names a URL")
			}
		case "fill":
			if st.Selector == "" || (st.Value == nil) == (st.Login == "") || (st.Login != "" && st.Login != "username" && st.Login != "password") {
				return errors.New("fill names a field, and a value or the login's username or password")
			}
		case "click":
			if st.Selector == "" {
				return errors.New("click names an element")
			}
		case "select":
			if st.Selector == "" || (st.Value == nil) == (st.Label == "") {
				return errors.New("select names a list, and a value or a label")
			}
		case "check":
			if st.Selector == "" || st.Checked == nil {
				return errors.New("check names a box and whether it is checked")
			}
		case "press":
			if _, ok := keys[st.Key]; !ok {
				return errors.New("press names a key it knows")
			}
		case "wait", "expect":
			if st.Selector == "" && st.Text == "" {
				return errors.New("wait and expect name an element or a text")
			}
		case "dialog":
			if st.Answer != "accept" && st.Answer != "dismiss" {
				return errors.New("dialog answers accept or dismiss")
			}
		case "table", "list", "read":
			if !extract {
				return errors.New("a sign-in's steps read no records")
			}
			if st.Selector == "" {
				return errors.New("a step reading records names where they are")
			}
			if err := validateExtract(st); err != nil {
				return err
			}
		default:
			return errors.New("a step does something this agent knows")
		}
	}
	return nil
}

func validateExtract(st Step) error {
	if st.Next != nil && (st.Next.Selector == "" || len(st.Next.Selector) > maxText || len(st.Next.Text) > maxText || st.Next.MaxPages < 0 || st.Next.MaxPages > maxPages) {
		return errors.New("next names its control, and at most 1,000 pages")
	}
	switch st.Do {
	case "table":
		if len(st.Columns) == 0 || len(st.Columns) > maxColumns || st.HeaderRow < 0 || st.HeaderRow > 100 {
			return errors.New("a table names its columns")
		}
		for f, c := range st.Columns {
			if !fieldName.MatchString(f) || c.Column == "" || len(c.Column) > maxText || c.Selector != "" || (c.Attribute != "" && !attrName.MatchString(c.Attribute)) {
				return errors.New("a table's field is a name, from a column's header or #n")
			}
			if strings.HasPrefix(c.Column, "#") && !columnRef.MatchString(c.Column) {
				return errors.New("a column by number is #1 to #999")
			}
		}
	case "list":
		if len(st.Fields) == 0 || len(st.Fields) > maxColumns {
			return errors.New("a list names its fields")
		}
		for f, c := range st.Fields {
			if !fieldName.MatchString(f) || c.Column != "" || len(c.Selector) > maxText || (c.Attribute != "" && !attrName.MatchString(c.Attribute)) {
				return errors.New("a list's field is a name, from an element within each record")
			}
		}
	case "read":
		if !fieldName.MatchString(st.Field) || st.Next != nil {
			return errors.New("read names the field it sets")
		}
	}
	return nil
}

// Failure is a step that did not do what it says.
type Failure struct {
	Index  int
	Reason string
	// Status is the system's HTTP status, for http_status.
	Status int
}

func (f *Failure) Error() string { return "step " + itoa(f.Index) + ": " + f.Reason }

func itoa(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for ; n > 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

// Output receives a run's records as they are read, in batches; false stops the run (enough).
type Output func(rows []map[string]any) bool

// Run runs steps in order. Records go to out as each page is read; a read step's value is merged
// into every record after it (and is a record of its own if the steps read no table or list).
// base is the index of the first step, so a failure names its place among every step sent.
func (s *Session) Run(ctx context.Context, steps []Step, base int, out Output) error {
	record := map[string]any{}
	listed := false
	for i, st := range steps {
		if err := ctx.Err(); err != nil {
			return &Failure{Index: base + i, Reason: ReasonTimeout}
		}
		stepCtx, cancel := context.WithTimeout(ctx, timeoutOf(st))
		reason, status, more := s.step(stepCtx, st, record, out, &listed)
		cancel()
		if reason == "" && ctx.Err() != nil {
			reason = ReasonTimeout
		}
		if reason != "" {
			// A read whose page could not load its records because a request that would send
			// data was refused says so, rather than that the records never showed.
			if _, writes, _ := s.Counts(); writes > 0 && (reason == ReasonNotFound || reason == ReasonTimeout) {
				s.mu.Lock()
				read := s.phase == PhaseRead
				s.mu.Unlock()
				if read {
					reason = ReasonReadOnly
				}
			}
			return &Failure{Index: base + i, Reason: reason, Status: status}
		}
		if !more {
			return nil
		}
	}
	if !listed && len(record) > 0 {
		out([]map[string]any{record})
	}
	return nil
}

func timeoutOf(st Step) time.Duration {
	if st.TimeoutMs > 0 {
		return time.Duration(st.TimeoutMs) * time.Millisecond
	}
	if st.Do == "goto" {
		return 2 * defaultTimeout
	}
	return defaultTimeout
}

// step runs one step: why it failed (""), the HTTP status for http_status, and whether to go on.
func (s *Session) step(ctx context.Context, st Step, record map[string]any, out Output, listed *bool) (string, int, bool) {
	switch st.Do {
	case "goto":
		m := s.before()
		if err := s.navigate(ctx, st.URL); err != nil {
			return failure(ctx, ReasonNavigation), 0, false
		}
		if err := s.settle(ctx, m, 2*time.Second); err != nil {
			return ReasonTimeout, 0, false
		}
		r, status := s.outcome(ctx)
		return r, status, r == ""
	case "click":
		return s.act(ctx, st, false)
	case "press":
		m := s.before()
		if err := s.press(ctx, st.Key); err != nil {
			return ReasonCrashed, 0, false
		}
		if err := s.settle(ctx, m, 500*time.Millisecond); err != nil {
			return ReasonTimeout, 0, false
		}
		r, status := s.outcome(ctx)
		return r, status, r == ""
	case "fill":
		return s.fill(ctx, st)
	case "select":
		var res struct {
			State string `json:"state"`
		}
		if r := s.poll(ctx, func() (string, bool) {
			if err := s.eval(ctx, selectScript, args(st), &res); err != nil {
				return evalReason(err), true
			}
			return stateReason(res.State)
		}); r != "" {
			return r, 0, false
		}
		return "", 0, true
	case "check":
		var res struct {
			State   string `json:"state"`
			Checked bool   `json:"checked"`
		}
		if err := s.eval(ctx, checkedScript, args(st), &res); err == nil && res.State == "done" && res.Checked == *st.Checked {
			return "", 0, true
		}
		if r, status, ok := s.act(ctx, st, true); !ok {
			return r, status, false
		}
		if err := s.eval(ctx, checkedScript, args(st), &res); err != nil || res.State != "done" || res.Checked != *st.Checked {
			return ReasonNotChecked, 0, false
		}
		return "", 0, true
	case "wait", "expect":
		var res struct {
			Found bool `json:"found"`
			Bad   bool `json:"bad"`
		}
		r := s.poll(ctx, func() (string, bool) {
			if err := s.eval(ctx, presentScript, args(st), &res); err != nil {
				return evalReason(err), false
			}
			if res.Bad {
				return ReasonSelector, true
			}
			if res.Found != st.Gone {
				return "", true
			}
			return ReasonNotFound, false
		})
		if r == ReasonNotFound && st.Do == "expect" {
			r = ReasonExpectation
		}
		return r, 0, r == ""
	case "dialog":
		s.setAccept(st.Answer == "accept")
		return "", 0, true
	case "read":
		var res struct {
			Missing bool    `json:"missing"`
			Bad     bool    `json:"bad"`
			Value   *string `json:"value"`
		}
		r := s.poll(ctx, func() (string, bool) {
			if err := s.eval(ctx, readScript, args(st), &res); err != nil {
				return evalReason(err), err == errTooLarge
			}
			if res.Bad {
				return ReasonSelector, true
			}
			if res.Missing {
				return ReasonNotFound, st.Optional
			}
			return "", true
		})
		if r == ReasonNotFound && st.Optional {
			record[st.Field] = nil
			return "", 0, true
		}
		if r != "" {
			return r, 0, false
		}
		if res.Value == nil {
			record[st.Field] = nil
		} else {
			record[st.Field] = *res.Value
		}
		return "", 0, true
	case "table", "list":
		*listed = true
		return s.extract(ctx, st, record, out)
	}
	return ReasonBlocked, 0, false
}

// act clicks an element once it can be clicked, then waits for what the click loads.
func (s *Session) act(ctx context.Context, st Step, label bool) (string, int, bool) {
	var res struct {
		State string  `json:"state"`
		X     float64 `json:"x"`
		Y     float64 `json:"y"`
	}
	a := args(st)
	a["viaLabel"] = label
	if r := s.poll(ctx, func() (string, bool) {
		if err := s.eval(ctx, targetScript, a, &res); err != nil {
			return evalReason(err), false
		}
		return stateReason(res.State)
	}); r != "" {
		return r, 0, false
	}
	m := s.before()
	if err := s.click(ctx, res.X, res.Y); err != nil {
		return failure(ctx, ReasonCrashed), 0, false
	}
	if err := s.settle(ctx, m, 500*time.Millisecond); err != nil {
		return ReasonTimeout, 0, false
	}
	r, status := s.outcome(ctx)
	return r, status, r == ""
}

// fill types a value, or the login, into a field once it can be typed into.
func (s *Session) fill(ctx context.Context, st Step) (string, int, bool) {
	var secret []byte
	value := ""
	switch st.Login {
	case "username":
		if s.login == nil {
			return ReasonLogin, 0, false
		}
		value = s.login.User
	case "password":
		if s.login == nil || s.login.Password == nil {
			return ReasonLogin, 0, false
		}
		secret = s.login.Password.Bytes()
	default:
		value = *st.Value
	}
	var res struct {
		State string `json:"state"`
		Mode  string `json:"mode"`
	}
	a := args(st)
	a["secret"] = secret != nil
	if secret == nil {
		a["value"] = value
	}
	if r := s.poll(ctx, func() (string, bool) {
		if err := s.eval(ctx, fillScript, a, &res); err != nil {
			return evalReason(err), false
		}
		return stateReason(res.State)
	}); r != "" {
		return r, 0, false
	}
	if res.State == "done" {
		return "", 0, true
	}
	var err error
	if secret != nil {
		err = s.typeSecret(ctx, secret)
	} else if value != "" {
		err = s.typeText(ctx, value)
	}
	if err != nil {
		return failure(ctx, ReasonCrashed), 0, false
	}
	_ = s.eval(ctx, changedScript, nil, nil)
	return "", 0, true
}

// extract reads a table's or list's records, page after page where it has a pager.
func (s *Session) extract(ctx context.Context, st Step, record map[string]any, out Output) (string, int, bool) {
	limit := maxValue
	pages := defaultMaxPages
	if st.Next != nil && st.Next.MaxPages > 0 {
		pages = st.Next.MaxPages
	}
	script := tableScript
	if st.Do == "list" {
		script = listScript
	}
	a := args(st)
	a["limit"] = limit
	if st.Do == "table" {
		a["columns"], a["headerRow"] = st.Columns, st.HeaderRow
	} else {
		a["fields"] = st.Fields
	}
	for page := 1; ; page++ {
		var res struct {
			Missing        bool             `json:"missing"`
			Bad            bool             `json:"bad"`
			MissingColumns []string         `json:"missingColumns"`
			Rows           []map[string]any `json:"rows"`
			Signature      string           `json:"signature"`
		}
		if r := s.poll(ctx, func() (string, bool) {
			if err := s.eval(ctx, script, a, &res); err != nil {
				return evalReason(err), err == errTooLarge
			}
			switch {
			case res.Bad:
				return ReasonSelector, true
			case res.Missing:
				return ReasonNotFound, false
			case len(res.MissingColumns) > 0:
				return ReasonColumn, false
			}
			return "", true
		}); r != "" {
			return r, 0, false
		}
		if len(res.Rows) > limit {
			return ReasonTooLarge, 0, false
		}
		for _, row := range res.Rows {
			for k, v := range record {
				if _, ok := row[k]; !ok {
					row[k] = v
				}
			}
		}
		if len(res.Rows) > 0 && !out(res.Rows) {
			return "", 0, false
		}
		if st.Next == nil || page >= pages {
			return "", 0, true
		}
		var next struct {
			Usable bool `json:"usable"`
		}
		na := map[string]any{"selector": st.Next.Selector, "text": st.Next.Text, "frame": st.Frame}
		if err := s.eval(ctx, nextScript, na, &next); err != nil || !next.Usable {
			return "", 0, true
		}
		if r, status, ok := s.act(ctx, Step{Do: "click", Selector: st.Next.Selector, Text: st.Next.Text, Frame: st.Frame}, false); !ok {
			return r, status, false
		}
		// The next page's records: until the table or list is not the one just read.
		before := res.Signature
		if r := s.poll(ctx, func() (string, bool) {
			var now struct {
				Signature string `json:"signature"`
				Missing   bool   `json:"missing"`
			}
			if err := s.eval(ctx, script, a, &now); err != nil {
				return evalReason(err), false
			}
			if !now.Missing && now.Signature != before {
				return "", true
			}
			return ReasonUnchanged, false
		}); r != "" {
			return r, 0, false
		}
	}
}

// poll tries until try says it is settled (true), or the step's time runs out: its last reason.
func (s *Session) poll(ctx context.Context, try func() (string, bool)) string {
	last := ReasonNotFound
	for {
		reason, settled := try()
		if settled {
			return reason
		}
		// A try cut short by the step's time keeps the reason before it.
		if reason != "" && reason != ReasonTimeout {
			last = reason
		}
		if r, _ := s.outcomeNow(); r != "" {
			return r
		}
		select {
		case <-time.After(100 * time.Millisecond):
		case <-ctx.Done():
			return last
		}
	}
}

// outcomeNow is a failure the page has already met (crashed, a guard not set), without asking it.
func (s *Session) outcomeNow() (string, int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	switch {
	case s.crashed:
		return ReasonCrashed, 0
	case s.broken != "":
		return ReasonBlocked, 0
	}
	return "", 0
}

// stateReason maps a script's element state to its reason, and whether that is final.
func stateReason(state string) (string, bool) {
	switch state {
	case "ready", "done":
		return "", true
	case "invalid":
		return ReasonSelector, true
	case "not_editable":
		return ReasonNotEditable, true
	case "option_missing":
		return ReasonOption, false
	case "hidden":
		return ReasonNotVisible, false
	case "disabled":
		return ReasonDisabled, false
	case "covered":
		return ReasonCovered, false
	}
	return ReasonNotFound, false
}

func evalReason(err error) string {
	if errors.Is(err, errTooLarge) {
		return ReasonTooLarge
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return ReasonTimeout
	}
	return ""
}

func failure(ctx context.Context, otherwise string) string {
	if ctx.Err() != nil {
		return ReasonTimeout
	}
	return otherwise
}

// args are a step's own values as its scripts take them: never a login.
func args(st Step) map[string]any {
	a := map[string]any{"selector": st.Selector, "frame": st.Frame, "text": st.Text, "label": st.Label, "attribute": st.Attribute}
	if st.Value != nil {
		a["value"] = *st.Value
	}
	return a
}
