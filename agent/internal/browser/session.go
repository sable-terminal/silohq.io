package browser

// A session is one run: a fresh browser with a fresh profile, one page, and the guards on what it
// may reach, all set before the page loads anything.
//
//   - Reach. Only the origins the run was given (scheme, host and port), each host one the agent's
//     owner allows (configuration targets). Two independent guards: the browser's resolver knows
//     only those hosts (one allowed by its network is pinned to the addresses the agent checked;
//     every other name is not found), and every request the page, its frames and its workers make
//     is held until the agent has checked its origin (the protocol's Fetch domain) and failed if it
//     is not one of them. The page cannot open a WebSocket, WebTransport or WebRTC peer (which
//     those checks would not see), nor a service worker or shared worker; a window it opens is
//     closed before it loads. No proxy is used, so no other machine resolves a name for it.
//   - What a read may send. After its sign-in steps a read sends only GET, HEAD and OPTIONS
//     requests: a form that would post is refused (read_only), so a read cannot change the
//     system, unless the agent's owner lets that connection's reads post forms. A write's steps
//     run on its grant, and may.
//   - The login. A step that fills from the login types it from the pages it was opened into
//     (package login), in a message built there and wiped after; an HTTP login the system asks
//     for is answered the same way, once per origin. It is never scripted, read back or returned.
//   - Nothing else leaves. No screenshot is taken, downloads are refused, dialogs are answered
//     as the run says (dismissed by default), and a failure is reported as the step and why,
//     never as the page's text. The profile is removed when the session closes.

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/netip"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"time"

	"silohq.io/agent/internal/login"
)

// Phase is what a session's steps may send: a sign-in's form, a read's GETs, a granted write's anything.
type Phase int

const (
	PhaseSignIn Phase = iota
	PhaseRead
	PhaseWrite
)

// signInPosts bounds what a sign-in may post: its form, and a step or two of an IdP's.
const signInPosts = 4

// Origin is one place a session may reach: http or https, a host and a port, and for a host the
// owner allows by its network the addresses the agent checked (nil: resolved by name, as allowed).
type Origin struct {
	Scheme string
	Host   string
	Port   int
	Addrs  []string
}

// Key is the origin as it is compared: scheme://host:port, the host in lower case.
func (o Origin) Key() string {
	return o.Scheme + "://" + strings.ToLower(o.Host) + ":" + strconv.Itoa(o.Port)
}

// OriginOfURL is the origin of an http or https URL.
func OriginOfURL(raw string) (Origin, bool) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.User != nil {
		return Origin{}, false
	}
	return originOf(u)
}

// ParseOrigin reads scheme://host[:port], the default port for the scheme when none is given.
func ParseOrigin(s string) (Origin, bool) {
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || (u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return Origin{}, false
	}
	return originOf(u)
}

func originOf(u *url.URL) (Origin, bool) {
	host := strings.ToLower(u.Hostname())
	if host == "" {
		return Origin{}, false
	}
	port := 80
	if u.Scheme == "https" {
		port = 443
	}
	if p := u.Port(); p != "" {
		n, err := strconv.Atoi(p)
		if err != nil || n < 1 || n > 65535 {
			return Origin{}, false
		}
		port = n
	}
	return Origin{Scheme: u.Scheme, Host: host, Port: port}, true
}

// Options are the owner's: the browser, where each run's profile is made, and how many run at once.
type Options struct {
	// Executable is the browser's absolute path: Chrome, Chromium or Edge.
	Executable string
	// ProfileRoot is a directory only the agent may use; each run's profile is made in it and removed.
	ProfileRoot string
	// NoSandbox runs the browser without its own sandbox: only where the agent runs inside a
	// container that is itself the sandbox, and the owner says so.
	NoSandbox   bool
	MaxSessions int
}

// Runner starts sessions, at most MaxSessions at once.
type Runner struct {
	opts  Options
	slots chan struct{}
}

// NewRunner checks the browser is there to start.
func NewRunner(o Options) (*Runner, error) {
	if !supported {
		return nil, errors.New("browser sessions do not run on this platform")
	}
	if !filepath.IsAbs(o.Executable) {
		return nil, errors.New("browser.executable is the browser's absolute path")
	}
	info, err := os.Stat(o.Executable)
	// Windows has no execute bit: there a program is a file.
	if err != nil || info.IsDir() || (runtime.GOOS != "windows" && info.Mode()&0o111 == 0) {
		return nil, fmt.Errorf("browser.executable is not a program this agent can run: %s", o.Executable)
	}
	if o.MaxSessions < 1 {
		o.MaxSessions = 2
	}
	if err := os.MkdirAll(o.ProfileRoot, 0o700); err != nil {
		return nil, fmt.Errorf("cannot make the browser's profile directory: %w", err)
	}
	// A run interrupted before it removed its profile (the host stopped) leaves it: removed now.
	if old, err := os.ReadDir(o.ProfileRoot); err == nil {
		for _, e := range old {
			if strings.HasPrefix(e.Name(), "run-") {
				_ = os.RemoveAll(filepath.Join(o.ProfileRoot, e.Name()))
			}
		}
	}
	return &Runner{opts: o, slots: make(chan struct{}, o.MaxSessions)}, nil
}

// window is one page of the session's: the first it made, or one a page opened (D327, limit 2).
type window struct {
	session, target, mainFrame string
	closed                     bool
	// What its document did since the last action began.
	docStatus  int
	docBlocked string // "", "blocked" (reach) or "read_only" (a read's form)
}

// frameCtx is where a step runs: a window's frame (its main frame, or one a frame chain names),
// the session its documents answer on, and its viewport's place in the window's.
type frameCtx struct {
	win   *window
	frame string
	// input is the session a person's input to the frame goes to: the window's, or that of the
	// nearest frame in a process of its own (which takes input in its own coordinates).
	input  string
	dx, dy float64
}

// frameNav counts a frame's navigations: asked for, begun, finished.
type frameNav struct{ requested, started, stopped int }

type world struct{ id, gen int }

// Session is one run's browser: its windows, their frames, and the guards on them.
type Session struct {
	c       *conn
	proc    *process
	profile string
	release func()
	origins map[string]bool
	login   *login.Login

	mu   sync.Mutex
	wake chan struct{}

	phase         Phase
	posts         int
	blocked       int
	blockedWrites int
	dialogs       int
	accept        bool
	authTried     map[string]int
	authRefused   bool
	crashed       bool
	broken        string // a guard that could not be set on a frame or worker: the run fails

	windows []*window
	active  *window
	// Every session the run attached (a window's, a frame's, a worker's), by the window it belongs to.
	sessions map[string]*window
	// A frame in a process of its own: its session, by its id (its target's).
	frameSessions map[string]string
	nav           map[string]*frameNav
	worlds        map[string]world
	// Until the first page is made: the target being made, and the sessions of pages attached as they were made.
	ready    bool
	creating chan struct{}
	making   string
	held     map[string]string

	downloads downloadState
}

// setUp makes the session's first page and sets every guard before it runs anything.
func (s *Session) setUp(ctx context.Context) error {
	ctx, cancel := context.WithTimeout(ctx, 30*time.Second)
	defer cancel()
	if err := s.c.call(ctx, "", "Browser.setDownloadBehavior", map[string]any{"behavior": "deny", "eventsEnabled": true}, nil); err != nil {
		return err
	}
	// Every top-level target is attached as it is made and held before it runs: the page this
	// session makes is guarded, then let go; the tab the browser opened as it started, and a worker
	// outside a page, are closed; once the run has begun, a window a page opens is guarded as the
	// first was, then let go.
	if err := s.c.call(ctx, "", "Target.setAutoAttach", map[string]any{"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true}, nil); err != nil {
		return err
	}
	// A new page's renderer can go as it starts (the browser replacing it): another page, then.
	var last error
	for attempt := 0; attempt < 3; attempt++ {
		if last = s.openPage(ctx); last == nil || ctx.Err() != nil {
			return last
		}
	}
	return last
}

// openPage makes the first page, sets its guards while it is held, and lets it run.
func (s *Session) openPage(ctx context.Context) error {
	creating := make(chan struct{})
	s.mu.Lock()
	s.creating, s.making, s.crashed = creating, "", false
	s.mu.Unlock()
	var created struct {
		TargetID string `json:"targetId"`
	}
	err := s.c.call(ctx, "", "Target.createTarget", map[string]any{"url": "about:blank"}, &created)
	s.mu.Lock()
	s.making = created.TargetID
	close(creating)
	s.mu.Unlock()
	if err != nil {
		return err
	}
	closeIt := func(err error) error {
		closeCtx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		defer cancel()
		_ = s.c.call(closeCtx, "", "Target.closeTarget", map[string]any{"targetId": created.TargetID}, nil)
		return err
	}
	var session string
	for {
		s.mu.Lock()
		session = s.held[created.TargetID]
		wake := s.wake
		s.mu.Unlock()
		if session != "" {
			break
		}
		select {
		case <-wake:
		case <-time.After(50 * time.Millisecond):
		case <-ctx.Done():
			return closeIt(ctx.Err())
		}
	}
	w := &window{session: session, target: created.TargetID}
	s.mu.Lock()
	s.sessions[session] = w
	s.active = w
	s.windows = []*window{w}
	s.mu.Unlock()
	if err := s.guardPage(ctx, w); err != nil {
		return closeIt(err)
	}
	// Running: its document answers.
	var st struct {
		Ready bool `json:"ready"`
	}
	if err := s.evalIn(ctx, s.top(), stateScript, nil, &st); err != nil {
		return closeIt(err)
	}
	if r, _ := s.outcomeNow(); r != "" {
		return closeIt(errors.New("the page went as it started"))
	}
	s.mu.Lock()
	s.ready = true
	s.mu.Unlock()
	return nil
}

// guardPage sets a held page's guards (its requests checked, its scripts' reach cut, its frames and
// workers attached as they are made) and lets it run.
func (s *Session) guardPage(ctx context.Context, w *window) error {
	for _, st := range []struct {
		method string
		params any
	}{
		{"Page.enable", nil},
		{"Network.enable", nil},
		{"Fetch.enable", map[string]any{"patterns": []map[string]any{{"urlPattern": "*", "requestStage": "Request"}}, "handleAuthRequests": true}},
		{"Page.addScriptToEvaluateOnNewDocument", map[string]any{"source": guardScript}},
		{"Target.setAutoAttach", map[string]any{"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true}},
	} {
		if err := s.c.call(ctx, w.session, st.method, st.params, nil); err != nil {
			return fmt.Errorf("%s: %w", st.method, err)
		}
	}
	var tree struct {
		FrameTree struct {
			Frame struct {
				ID string `json:"id"`
			} `json:"frame"`
		} `json:"frameTree"`
	}
	if err := s.c.call(ctx, w.session, "Page.getFrameTree", nil, &tree); err != nil {
		return err
	}
	s.mu.Lock()
	w.mainFrame = tree.FrameTree.Frame.ID
	s.mu.Unlock()
	return s.c.call(ctx, w.session, "Runtime.runIfWaitingForDebugger", nil, nil)
}

// Close ends the browser and removes its profile.
func (s *Session) Close() {
	if s.c != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 3*time.Second)
		_ = s.c.call(ctx, "", "Browser.close", nil, nil)
		cancel()
		s.c.close()
	}
	if s.proc != nil {
		s.proc.end(3 * time.Second)
	}
	for i := 0; i < 5; i++ {
		if os.RemoveAll(s.profile) == nil {
			break
		}
		time.Sleep(200 * time.Millisecond)
	}
	s.release()
}

// Counts says what the guards did, for the log: requests refused for their origin, forms a read
// was refused, dialogs answered.
func (s *Session) Counts() (blocked, blockedWrites, dialogs int) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.blocked, s.blockedWrites, s.dialogs
}

// SetPhase says what the steps that follow may send.
func (s *Session) SetPhase(p Phase) {
	s.mu.Lock()
	s.phase, s.posts = p, 0
	s.mu.Unlock()
}

func (s *Session) signal() {
	close(s.wake)
	s.wake = make(chan struct{})
}

func (s *Session) windowOf(session string) *window {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sessions[session]
}

func (s *Session) navOf(frame string) *frameNav {
	n := s.nav[frame]
	if n == nil {
		n = &frameNav{}
		s.nav[frame] = n
	}
	return n
}

// onEvent runs on the reader: it records, and answers the browser only from goroutines of its own.
func (s *Session) onEvent(ev event) {
	switch ev.Method {
	case "Fetch.requestPaused":
		var p struct {
			RequestID string `json:"requestId"`
			Request   struct {
				URL    string `json:"url"`
				Method string `json:"method"`
			} `json:"request"`
			ResourceType string `json:"resourceType"`
			FrameID      string `json:"frameId"`
		}
		if json.Unmarshal(ev.Params, &p) != nil {
			return
		}
		verdict := s.check(ev.Session, p.Request.URL, p.Request.Method, p.ResourceType == "Document", p.FrameID)
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			if verdict == "" {
				_ = s.c.call(ctx, ev.Session, "Fetch.continueRequest", map[string]any{"requestId": p.RequestID}, nil)
				return
			}
			_ = s.c.call(ctx, ev.Session, "Fetch.failRequest", map[string]any{"requestId": p.RequestID, "errorReason": "BlockedByClient"}, nil)
		}()
	case "Fetch.authRequired":
		var p struct {
			RequestID     string `json:"requestId"`
			AuthChallenge struct {
				Source string `json:"source"`
				Origin string `json:"origin"`
			} `json:"authChallenge"`
		}
		if json.Unmarshal(ev.Params, &p) != nil {
			return
		}
		go s.answerAuth(ev.Session, p.RequestID, p.AuthChallenge.Source, p.AuthChallenge.Origin)
	case "Network.responseReceived":
		var p struct {
			Type     string `json:"type"`
			FrameID  string `json:"frameId"`
			Response struct {
				Status int `json:"status"`
			} `json:"response"`
		}
		if json.Unmarshal(ev.Params, &p) != nil || p.Type != "Document" {
			return
		}
		s.mu.Lock()
		if w := s.sessions[ev.Session]; w != nil && w.session == ev.Session && p.FrameID == w.mainFrame {
			w.docStatus = p.Response.Status
			s.signal()
		}
		s.mu.Unlock()
	case "Page.frameRequestedNavigation", "Page.frameStartedLoading", "Page.frameStoppedLoading":
		var p struct {
			FrameID string `json:"frameId"`
		}
		if json.Unmarshal(ev.Params, &p) != nil || p.FrameID == "" {
			return
		}
		s.mu.Lock()
		n := s.navOf(p.FrameID)
		switch ev.Method {
		case "Page.frameRequestedNavigation":
			n.requested++
		case "Page.frameStartedLoading":
			n.started++
		default:
			n.stopped++
		}
		s.signal()
		s.mu.Unlock()
	case "Page.javascriptDialogOpening":
		// A dialog in any window or frame of the run's, answered as the steps say.
		s.mu.Lock()
		accept := s.accept
		s.dialogs++
		s.mu.Unlock()
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
			defer cancel()
			_ = s.c.call(ctx, ev.Session, "Page.handleJavaScriptDialog", map[string]any{"accept": accept}, nil)
		}()
	case "Browser.downloadWillBegin", "Browser.downloadProgress":
		s.onDownload(ev)
	case "Target.attachedToTarget":
		var p struct {
			SessionID  string `json:"sessionId"`
			TargetInfo struct {
				TargetID string `json:"targetId"`
				Type     string `json:"type"`
			} `json:"targetInfo"`
		}
		if json.Unmarshal(ev.Params, &p) != nil {
			return
		}
		go s.attached(ev.Session, p.SessionID, p.TargetInfo.TargetID, p.TargetInfo.Type)
	case "Target.detachedFromTarget":
		var p struct {
			SessionID string `json:"sessionId"`
		}
		if json.Unmarshal(ev.Params, &p) == nil && p.SessionID != "" {
			s.detached(p.SessionID)
		}
	case "Inspector.targetCrashed", "Inspector.detached":
		s.mu.Lock()
		if w := s.sessions[ev.Session]; w != nil && w.session == ev.Session && w == s.active {
			s.crashed = true
			s.signal()
		}
		s.mu.Unlock()
	}
}

// detached forgets a session; a window that went is closed, and the steps return to the first.
func (s *Session) detached(session string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := s.sessions[session]
	delete(s.sessions, session)
	for frame, fs := range s.frameSessions {
		if fs == session {
			delete(s.frameSessions, frame)
		}
	}
	if w == nil || w.session != session {
		return
	}
	w.closed = true
	if w == s.active {
		if first := s.windows[0]; first != w && !first.closed {
			s.active = first
		} else {
			s.crashed = true
		}
	}
	s.signal()
}

// check is a request's verdict: "" to let it go, or why not.
func (s *Session) check(session, raw, method string, document bool, frame string) string {
	u, err := url.Parse(raw)
	verdict := ""
	if err != nil {
		verdict = "blocked"
	} else if o, ok := originOf(u); !ok || !s.origins[o.Key()] {
		verdict = "blocked"
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if verdict == "" {
		switch m := strings.ToUpper(method); {
		case m == "GET" || m == "HEAD" || m == "OPTIONS" || s.phase == PhaseWrite:
		case s.phase == PhaseSignIn && s.posts < signInPosts:
			s.posts++
		default:
			verdict = "read_only"
		}
	}
	switch verdict {
	case "blocked":
		s.blocked++
	case "read_only":
		s.blockedWrites++
	}
	if w := s.sessions[session]; verdict != "" && document && w != nil && frame == w.mainFrame {
		w.docBlocked = verdict
		s.signal()
	}
	return verdict
}

// answerAuth answers a server's HTTP login (Basic, Digest) for an origin of the run with the
// connection's login, once per origin; a second ask is a refusal of it.
func (s *Session) answerAuth(session, requestID, source, origin string) {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	cancelAuth := func() {
		_ = s.c.call(ctx, session, "Fetch.continueWithAuth", map[string]any{"requestId": requestID, "authChallengeResponse": map[string]any{"response": "CancelAuth"}}, nil)
	}
	u, err := url.Parse(origin)
	o, ok := Origin{}, err == nil
	if ok {
		o, ok = originOf(u)
	}
	s.mu.Lock()
	allowed := ok && source == "Server" && s.origins[o.Key()] && s.login != nil && s.login.Password != nil && s.authTried[o.Key()] == 0
	if ok {
		s.authTried[o.Key()]++
	}
	if !allowed && s.login != nil {
		s.authRefused = true
		s.signal()
	}
	s.mu.Unlock()
	if !allowed {
		cancelAuth()
		return
	}
	user, _ := json.Marshal(s.login.User)
	_ = s.sendSecret(ctx, session, "Fetch.continueWithAuth",
		`{"requestId":`+quote(requestID)+`,"authChallengeResponse":{"response":"ProvideCredentials","username":`+string(user)+`,"password":"`, s.login.Password.Bytes(), `"}}`)
}

// attached guards a target as it is made, before it runs: the first page (openPage), a window a
// page opened (once the run has begun), a frame in a process of its own, a dedicated worker.
// Anything else is closed.
func (s *Session) attached(parent, session, target, kind string) {
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	fail := func(why string) {
		s.mu.Lock()
		if s.broken == "" {
			s.broken = why
		}
		s.signal()
		s.mu.Unlock()
	}
	closeTarget := func() { _ = s.c.call(ctx, "", "Target.closeTarget", map[string]any{"targetId": target}, nil) }
	switch kind {
	case "page":
		s.mu.Lock()
		creating, ready := s.creating, s.ready
		s.mu.Unlock()
		if !ready && creating != nil {
			select {
			case <-creating:
			case <-ctx.Done():
			}
		}
		s.mu.Lock()
		ours := !s.ready && target == s.making
		if ours {
			s.held[target] = session
			s.signal()
		}
		ready = s.ready
		s.mu.Unlock()
		if ours {
			return
		}
		if !ready {
			// The tab the browser opened as it started.
			closeTarget()
			return
		}
		// A window a page of the run's opened: guarded as the first was, then let go.
		w := &window{session: session, target: target}
		s.mu.Lock()
		s.sessions[session] = w
		s.mu.Unlock()
		if err := s.guardPage(ctx, w); err != nil {
			s.mu.Lock()
			delete(s.sessions, session)
			s.mu.Unlock()
			closeTarget()
			return
		}
		s.mu.Lock()
		s.windows = append(s.windows, w)
		s.signal()
		s.mu.Unlock()
	case "iframe":
		// A frame in a process of its own (another site's): its target's id is the frame's.
		s.mu.Lock()
		owner := s.sessions[parent]
		if owner != nil {
			s.sessions[session] = owner
			s.frameSessions[target] = session
		}
		s.mu.Unlock()
		for _, st := range []struct {
			method string
			params any
		}{
			{"Page.enable", nil},
			{"Fetch.enable", map[string]any{"patterns": []map[string]any{{"urlPattern": "*", "requestStage": "Request"}}, "handleAuthRequests": true}},
			{"Page.addScriptToEvaluateOnNewDocument", map[string]any{"source": guardScript}},
			{"Target.setAutoAttach", map[string]any{"autoAttach": true, "waitForDebuggerOnStart": true, "flatten": true}},
		} {
			if err := s.c.call(ctx, session, st.method, st.params, nil); err != nil {
				fail("frame")
				return
			}
		}
		_ = s.c.call(ctx, session, "Runtime.runIfWaitingForDebugger", nil, nil)
	case "worker":
		// A dedicated worker's requests go through its page's checks (the browser offers no
		// interception of its own in a worker); before it runs it loses WebSocket and WebTransport.
		s.mu.Lock()
		if owner := s.sessions[parent]; owner != nil {
			s.sessions[session] = owner
		}
		s.mu.Unlock()
		if err := s.c.call(ctx, session, "Runtime.evaluate", map[string]any{"expression": workerGuard, "silent": true}, nil); err != nil {
			fail("worker")
			return
		}
		_ = s.c.call(ctx, session, "Runtime.runIfWaitingForDebugger", nil, nil)
	default:
		// A service worker, a shared worker: none runs.
		closeTarget()
	}
}

// sendSecret sends one command whose params are prefix, the secret JSON-escaped, then suffix,
// built in pages outside Go's heap and wiped once written.
func (s *Session) sendSecret(ctx context.Context, session, method, prefix string, secret []byte, suffix string) error {
	id := s.c.next.Add(1)
	head := `{"id":` + strconv.FormatInt(id, 10) + `,"sessionId":` + quote(session) + `,"method":` + quote(method) + `,"params":` + prefix
	buf, err := login.NewScratch(len(head) + 6*len(secret) + len(suffix) + 2)
	if err != nil {
		return err
	}
	defer buf.Destroy()
	b := buf.Bytes()
	n := copy(b, head)
	const hex = "0123456789abcdef"
	for _, c := range secret {
		switch {
		case c == '"' || c == '\\':
			b[n], b[n+1] = '\\', c
			n += 2
		case c < 0x20:
			copy(b[n:], []byte{'\\', 'u', '0', '0', hex[c>>4], hex[c&0xf]})
			n += 6
		default:
			b[n] = c
			n++
		}
	}
	n += copy(b[n:], suffix+"}")
	b[n] = 0
	n++
	return s.c.roundTrip(ctx, id, b[:n], nil)
}

func quote(v string) string {
	b, _ := json.Marshal(v)
	return string(b)
}

// top is the active window's main frame.
func (s *Session) top() frameCtx {
	s.mu.Lock()
	defer s.mu.Unlock()
	return frameCtx{win: s.active, frame: s.active.mainFrame, input: s.active.session}
}

// sessionOf is the session a frame's documents answer on now: its own, if it is in a process of
// its own (which a navigation can change), or its window's.
func (s *Session) sessionOf(fc frameCtx) string {
	s.mu.Lock()
	defer s.mu.Unlock()
	if fs, ok := s.frameSessions[fc.frame]; ok {
		return fs
	}
	return fc.win.session
}

// evalIn runs a script in the agent's isolated world of a frame, with the helpers and one argument.
func (s *Session) evalIn(ctx context.Context, fc frameCtx, script string, arg any, out any) error {
	a, err := json.Marshal(arg)
	if err != nil {
		return err
	}
	expression := "((" + script + ")((" + prelude + ")(), " + string(a) + "))"
	for attempt := 0; ; attempt++ {
		session := s.sessionOf(fc)
		world, err := s.isolatedWorld(ctx, session, fc.frame)
		if err != nil {
			var refused *cdpError
			if errors.As(err, &refused) && attempt < 3 {
				time.Sleep(50 * time.Millisecond)
				continue
			}
			return err
		}
		var res struct {
			Result struct {
				Value json.RawMessage `json:"value"`
			} `json:"result"`
			ExceptionDetails *struct {
				Exception struct {
					Description string `json:"description"`
				} `json:"exception"`
			} `json:"exceptionDetails"`
		}
		err = s.c.call(ctx, session, "Runtime.evaluate", map[string]any{
			"expression": expression, "contextId": world, "returnByValue": true, "awaitPromise": true, "silent": true,
		}, &res)
		var refused *cdpError
		if errors.As(err, &refused) && attempt < 3 {
			// The document went (a navigation) between making the world and using it: again.
			s.forgetWorld(fc.frame)
			continue
		}
		if err != nil {
			return err
		}
		if res.ExceptionDetails != nil {
			if strings.Contains(res.ExceptionDetails.Exception.Description, "silo:too_large") {
				return errTooLarge
			}
			return errScript
		}
		if out == nil {
			return nil
		}
		return json.Unmarshal(res.Result.Value, out)
	}
}

// eval runs a script in the active window's main frame.
func (s *Session) eval(ctx context.Context, script string, arg any, out any) error {
	return s.evalIn(ctx, s.top(), script, arg, out)
}

var (
	errTooLarge = errors.New("a value is over the bound")
	errScript   = errors.New("a script failed in the page")
)

// isolatedWorld is the agent's own world in a frame's current document, made once per document.
func (s *Session) isolatedWorld(ctx context.Context, session, frame string) (int, error) {
	s.mu.Lock()
	gen := s.navOf(frame).started
	if w, ok := s.worlds[frame]; ok && w.gen == gen {
		s.mu.Unlock()
		return w.id, nil
	}
	s.mu.Unlock()
	var made struct {
		ExecutionContextID int `json:"executionContextId"`
	}
	if err := s.c.call(ctx, session, "Page.createIsolatedWorld", map[string]any{"frameId": frame, "worldName": "silo"}, &made); err != nil {
		return 0, err
	}
	s.mu.Lock()
	s.worlds[frame] = world{id: made.ExecutionContextID, gen: gen}
	s.mu.Unlock()
	return made.ExecutionContextID, nil
}

func (s *Session) forgetWorld(frame string) {
	s.mu.Lock()
	delete(s.worlds, frame)
	s.mu.Unlock()
}

// frameScript finds a frame element in a document, brings it into view, and says where its content
// starts in that document's viewport.
const frameScript = `(H, a) => {
  let el;
  try { el = document.querySelector(a.selector); } catch (e) { return { state: 'invalid' }; }
  if (!el) return { state: 'missing' };
  const tag = el.tagName.toLowerCase();
  if (tag !== 'iframe' && tag !== 'frame') return { state: 'not_frame' };
  if (a.scroll) el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  const st = el.ownerDocument.defaultView.getComputedStyle(el);
  return { state: 'ready', x: r.left + el.clientLeft + parseFloat(st.paddingLeft || '0'), y: r.top + el.clientTop + parseFloat(st.paddingTop || '0') };
}`

// enterFrame is the frame a frame element in fc holds: its id (the document of a frame in another
// process too), and where its content sits in the window's viewport. "" and a reason while it is not
// (yet) there.
func (s *Session) enterFrame(ctx context.Context, fc frameCtx, selector string, scroll bool) (frameCtx, string) {
	var at struct {
		State string  `json:"state"`
		X     float64 `json:"x"`
		Y     float64 `json:"y"`
	}
	if err := s.evalIn(ctx, fc, frameScript, map[string]any{"selector": selector, "scroll": scroll}, &at); err != nil {
		return frameCtx{}, ReasonNotFound
	}
	switch at.State {
	case "invalid":
		return frameCtx{}, ReasonSelector
	case "not_frame":
		return frameCtx{}, ReasonNotFrame
	case "missing":
		return frameCtx{}, ReasonNotFound
	}
	// The element itself, to ask the browser which frame it holds.
	session := s.sessionOf(fc)
	worldID, err := s.isolatedWorld(ctx, session, fc.frame)
	if err != nil {
		return frameCtx{}, ReasonNotFound
	}
	var obj struct {
		Result struct {
			ObjectID string `json:"objectId"`
		} `json:"result"`
	}
	if err := s.c.call(ctx, session, "Runtime.evaluate", map[string]any{
		"expression": "document.querySelector(" + quote(selector) + ")", "contextId": worldID, "returnByValue": false, "silent": true,
	}, &obj); err != nil || obj.Result.ObjectID == "" {
		return frameCtx{}, ReasonNotFound
	}
	defer func() {
		_ = s.c.call(ctx, session, "Runtime.releaseObject", map[string]any{"objectId": obj.Result.ObjectID}, nil)
	}()
	var node struct {
		Node struct {
			FrameID string `json:"frameId"`
		} `json:"node"`
	}
	if err := s.c.call(ctx, session, "DOM.describeNode", map[string]any{"objectId": obj.Result.ObjectID}, &node); err != nil || node.Node.FrameID == "" {
		return frameCtx{}, ReasonNotFound
	}
	// A frame in a process of its own takes input itself, in its own coordinates.
	s.mu.Lock()
	own, ok := s.frameSessions[node.Node.FrameID]
	s.mu.Unlock()
	if ok {
		return frameCtx{win: fc.win, frame: node.Node.FrameID, input: own}, ""
	}
	return frameCtx{win: fc.win, frame: node.Node.FrameID, input: fc.input, dx: fc.dx + at.X, dy: fc.dy + at.Y}, ""
}

// frameFor is where a step's frame chain leads, from the active window's main frame; scroll brings
// each frame into view in its parent.
func (s *Session) frameFor(ctx context.Context, chain []string, scroll bool) (frameCtx, string) {
	fc := s.top()
	for _, selector := range chain {
		next, reason := s.enterFrame(ctx, fc, selector, scroll)
		if reason != "" {
			return frameCtx{}, reason
		}
		fc = next
	}
	return fc, ""
}

// marks is where navigation stood, in the window's main frame and the frame acted in, before an action.
type marks struct {
	win             *window
	main, frame     frameNav
	mainID, frameID string
	windows         int
}

// before clears what the last action left (its document's status and refusal) and marks where navigation stands.
func (s *Session) before(fc frameCtx) marks {
	s.mu.Lock()
	defer s.mu.Unlock()
	w := fc.win
	w.docStatus, w.docBlocked = 0, ""
	return marks{win: w, main: *s.navOf(w.mainFrame), frame: *s.navOf(fc.frame), mainID: w.mainFrame, frameID: fc.frame, windows: len(s.windows)}
}

// settle waits, after an action, for a navigation it began, in the window's main frame or the frame
// acted in, to finish loading: one that begins within a moment of the action (longer where the page
// asked for one), or none. A window the action closed returns to the first, and is settled.
func (s *Session) settle(ctx context.Context, m marks, wait time.Duration) error {
	began := time.Now()
	navigated := ""
	for {
		s.mu.Lock()
		if m.win.closed {
			s.mu.Unlock()
			return nil
		}
		main, frame := *s.navOf(m.mainID), *s.navOf(m.frameID)
		requested := main.requested > m.main.requested || frame.requested > m.frame.requested
		started := main.started > m.main.started || frame.started > m.frame.started
		loading := main.started > main.stopped || frame.started > frame.stopped
		blocked := m.win.docBlocked != "" || s.crashed
		wake := s.wake
		s.mu.Unlock()
		if blocked || (started && !loading) {
			if main.started > m.main.started {
				navigated = m.mainID
			} else {
				navigated = m.frameID
			}
			break
		}
		if !started {
			limit := wait
			if requested {
				limit += 2 * time.Second
			}
			if time.Since(began) > limit {
				return nil
			}
		}
		select {
		case <-wake:
		case <-time.After(50 * time.Millisecond):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	// Loaded: until the document says it is complete.
	fc := frameCtx{win: m.win, frame: navigated}
	for {
		var st struct {
			Ready bool `json:"ready"`
			Error bool `json:"error"`
		}
		if err := s.evalIn(ctx, fc, stateScript, nil, &st); err == nil && (st.Ready || st.Error) {
			return nil
		}
		s.mu.Lock()
		closed := m.win.closed
		s.mu.Unlock()
		if closed {
			return nil
		}
		select {
		case <-time.After(50 * time.Millisecond):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
}

// outcome says how the document the last action loaded in the active window ended: refused
// (blocked, read_only), the system's HTTP error, the browser's error page, a refused HTTP login,
// or well ("").
func (s *Session) outcome(ctx context.Context) (string, int) {
	s.mu.Lock()
	w := s.active
	blocked, status, crashed, broken, authRefused := w.docBlocked, w.docStatus, s.crashed, s.broken, s.authRefused
	s.mu.Unlock()
	switch {
	case crashed:
		return ReasonCrashed, 0
	case broken != "":
		return ReasonBlocked, 0
	case blocked != "":
		return blocked, 0
	case authRefused:
		return ReasonLogin, 0
	case status >= 400:
		return ReasonHTTPStatus, status
	}
	var st struct {
		Error bool `json:"error"`
	}
	if err := s.eval(ctx, stateScript, nil, &st); err == nil && st.Error {
		return ReasonNavigation, 0
	}
	return "", 0
}

// outcomeNow is a failure the run has already met (crashed, a guard not set), without asking the page.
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

// navigate loads a URL of the run's origins in the active window.
func (s *Session) navigate(ctx context.Context, raw string) error {
	var res struct {
		ErrorText string `json:"errorText"`
	}
	return s.c.call(ctx, s.top().win.session, "Page.navigate", map[string]any{"url": raw}, &res)
}

// click presses and releases the left button at a point, as a person's click is, through the
// session that takes the frame's input.
func (s *Session) click(ctx context.Context, session string, x, y float64) error {
	for _, e := range []map[string]any{
		{"type": "mouseMoved", "x": x, "y": y},
		{"type": "mousePressed", "x": x, "y": y, "button": "left", "buttons": 1, "clickCount": 1},
		{"type": "mouseReleased", "x": x, "y": y, "button": "left", "buttons": 0, "clickCount": 1},
	} {
		if err := s.c.call(ctx, session, "Input.dispatchMouseEvent", e, nil); err != nil {
			return err
		}
	}
	return nil
}

// keys are the keys a step may press.
var keys = map[string]struct {
	code string
	vk   int
	text string
}{
	"Enter": {"Enter", 13, "\r"}, "Tab": {"Tab", 9, ""}, "Escape": {"Escape", 27, ""}, "Backspace": {"Backspace", 8, ""},
	"Delete": {"Delete", 46, ""}, "ArrowUp": {"ArrowUp", 38, ""}, "ArrowDown": {"ArrowDown", 40, ""}, "ArrowLeft": {"ArrowLeft", 37, ""},
	"ArrowRight": {"ArrowRight", 39, ""}, "PageUp": {"PageUp", 33, ""}, "PageDown": {"PageDown", 34, ""}, "Home": {"Home", 36, ""},
	"End": {"End", 35, ""}, "Space": {"Space", 32, " "},
}

func (s *Session) press(ctx context.Context, session, key string) error {
	k := keys[key]
	name := key
	if key == "Space" {
		name = " "
	}
	down := map[string]any{"type": "rawKeyDown", "key": name, "code": k.code, "windowsVirtualKeyCode": k.vk, "nativeVirtualKeyCode": k.vk}
	if k.text != "" {
		down["type"], down["text"], down["unmodifiedText"] = "keyDown", k.text, k.text
	}
	if err := s.c.call(ctx, session, "Input.dispatchKeyEvent", down, nil); err != nil {
		return err
	}
	return s.c.call(ctx, session, "Input.dispatchKeyEvent", map[string]any{"type": "keyUp", "key": name, "code": k.code, "windowsVirtualKeyCode": k.vk, "nativeVirtualKeyCode": k.vk}, nil)
}

// typeText types text into the focused field, as a keyboard's input is.
func (s *Session) typeText(ctx context.Context, session, text string) error {
	return s.c.call(ctx, session, "Input.insertText", map[string]any{"text": text}, nil)
}

// typeSecret types a secret into the focused field, from its own pages.
func (s *Session) typeSecret(ctx context.Context, session string, secret []byte) error {
	return s.sendSecret(ctx, session, "Input.insertText", `{"text":"`, secret, `"}`)
}

// setAccept says how the dialogs that follow are answered.
func (s *Session) setAccept(accept bool) {
	s.mu.Lock()
	s.accept = accept
	s.mu.Unlock()
}

// switchWindow makes the newest window the run's pages opened (waiting for one) or the first the
// active one.
func (s *Session) switchWindow(ctx context.Context, which string) string {
	for {
		s.mu.Lock()
		var to *window
		if which == "first" {
			to = s.windows[0]
		} else {
			for i := len(s.windows) - 1; i > 0; i-- {
				if !s.windows[i].closed && s.windows[i] != s.active {
					to = s.windows[i]
					break
				}
			}
		}
		if to != nil && !to.closed {
			s.active = to
			s.mu.Unlock()
			// Until its document has loaded.
			for {
				var st struct {
					Ready bool `json:"ready"`
					Error bool `json:"error"`
				}
				if err := s.eval(ctx, stateScript, nil, &st); err == nil && (st.Ready || st.Error) {
					if st.Error {
						return ReasonNavigation
					}
					return ""
				}
				select {
				case <-time.After(50 * time.Millisecond):
				case <-ctx.Done():
					return ReasonTimeout
				}
			}
		}
		wake := s.wake
		s.mu.Unlock()
		if which == "first" {
			return ReasonWindowGone
		}
		select {
		case <-wake:
		case <-time.After(50 * time.Millisecond):
		case <-ctx.Done():
			return ReasonNoWindow
		}
	}
}

// Open starts a browser for the origins given and readies its page, with every guard set.
func (r *Runner) Open(ctx context.Context, origins []Origin, l *login.Login) (*Session, error) {
	select {
	case r.slots <- struct{}{}:
	case <-ctx.Done():
		return nil, ctx.Err()
	}
	release := func() { <-r.slots }
	profile, err := os.MkdirTemp(r.opts.ProfileRoot, "run-")
	if err != nil {
		release()
		return nil, err
	}
	s := &Session{profile: profile, release: release, origins: map[string]bool{}, login: l, wake: make(chan struct{}), authTried: map[string]int{}, held: map[string]string{},
		sessions: map[string]*window{}, frameSessions: map[string]string{}, nav: map[string]*frameNav{}, worlds: map[string]world{}}
	s.downloads.dir = filepath.Join(profile, "downloads")
	for _, o := range origins {
		s.origins[o.Key()] = true
	}
	proc, w, rd, err := launch(r.opts.Executable, r.args(profile, origins), browserEnv())
	if err != nil {
		_ = os.RemoveAll(profile)
		release()
		return nil, err
	}
	s.proc = proc
	s.c = newConn(w, rd, s.onEvent)
	if err := s.setUp(ctx); err != nil {
		s.Close()
		return nil, err
	}
	return s, nil
}

// args are the browser's switches: headless, its pipe, a fresh profile, nothing in the background
// that would reach anywhere, no proxy, and a resolver that knows only the run's hosts.
func (r *Runner) args(profile string, origins []Origin) []string {
	args := []string{
		"--headless", "--remote-debugging-pipe", "--user-data-dir=" + profile,
		"--no-first-run", "--no-default-browser-check", "--disable-extensions", "--disable-component-extensions-with-background-pages",
		"--disable-background-networking", "--disable-sync", "--disable-default-apps", "--disable-component-update",
		"--disable-domain-reliability", "--disable-client-side-phishing-detection", "--disable-breakpad", "--no-pings",
		"--password-store=basic", "--use-mock-keychain", "--no-proxy-server",
		"--host-resolver-rules=" + resolverRules(origins),
		"--force-webrtc-ip-handling-policy=disable_non_proxied_udp", "--deny-permission-prompts",
		"--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,AutofillServerCommunication,CertificateTransparencyComponentUpdater,InterestFeedContentSuggestions",
		"--mute-audio", "--hide-scrollbars", "--disable-gpu", "--disable-dev-shm-usage", "--window-size=1366,900",
	}
	if r.opts.NoSandbox {
		args = append(args, "--no-sandbox")
	}
	return append(args, "about:blank")
}

// resolverRules: a host allowed by its network maps to the address the agent checked; one allowed
// by name is resolved as the host resolves it, and an address given is let through; every other
// name or address is not found (the rules match addresses as names).
func resolverRules(origins []Origin) string {
	var rules []string
	seen := map[string]bool{}
	for _, o := range origins {
		if seen[o.Host] {
			continue
		}
		seen[o.Host] = true
		if a, err := netip.ParseAddr(o.Host); err == nil {
			// The resolver's rules match an address as they match a name: one given is let through.
			rules = append(rules, "EXCLUDE "+o.Host)
			if a.Is6() {
				rules = append(rules, "EXCLUDE ["+o.Host+"]")
			}
			continue
		}
		if len(o.Addrs) > 0 {
			rules = append(rules, "MAP "+o.Host+" "+hostForRule(o.Addrs[0]))
		} else {
			rules = append(rules, "EXCLUDE "+o.Host)
		}
	}
	return strings.Join(append(rules, "MAP * ~NOTFOUND"), ",")
}

func hostForRule(addr string) string {
	if a, err := netip.ParseAddr(addr); err == nil && a.Is6() {
		return "[" + a.String() + "]"
	}
	return addr
}

// browserEnv is what the browser is given of the agent's environment: nothing that could carry a secret.
func browserEnv() []string {
	var env []string
	for _, k := range []string{"PATH", "HOME", "USER", "LANG", "LC_ALL", "TZ", "TMPDIR", "XDG_RUNTIME_DIR",
		// What a browser needs on Windows to start at all.
		"SYSTEMROOT", "SYSTEMDRIVE", "WINDIR", "TEMP", "TMP", "USERPROFILE", "LOCALAPPDATA", "APPDATA", "PROGRAMDATA", "PROGRAMFILES", "PROGRAMFILES(X86)", "COMMONPROGRAMFILES"} {
		if v, ok := os.LookupEnv(k); ok {
			env = append(env, k+"="+v)
		}
	}
	return env
}
