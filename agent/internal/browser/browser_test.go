package browser

// These run the host's own browser against a small system served here: SILO_TEST_BROWSER names it,
// or the usual Chrome on macOS and Chromium on Linux; without one they are skipped.

import (
	"context"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"silohq.io/agent/internal/login"
)

func testBrowser(t *testing.T) string {
	t.Helper()
	candidates := []string{os.Getenv("SILO_TEST_BROWSER")}
	if runtime.GOOS == "darwin" {
		candidates = append(candidates, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
	} else {
		candidates = append(candidates, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome")
	}
	for _, c := range candidates {
		if c == "" {
			continue
		}
		if info, err := os.Stat(c); err == nil && !info.IsDir() {
			return c
		}
	}
	t.Skip("no browser on this host (set SILO_TEST_BROWSER)")
	return ""
}

// legacy is a small system with no API: a login form, a paged table of orders, an order's page
// with a form, and pages that try to reach elsewhere.
type legacy struct {
	mu        sync.Mutex
	totals    map[string]string
	posts     atomic.Int32
	elsewhere atomic.Int32
	other     string // an origin the run is not given
}

func (l *legacy) handler() http.Handler {
	mux := http.NewServeMux()
	signedIn := func(r *http.Request) bool {
		c, err := r.Cookie("session")
		return err == nil && c.Value == "ok"
	}
	page := func(w http.ResponseWriter, body string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<!doctype html><html><body>%s</body></html>", body)
	}
	mux.HandleFunc("/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			l.posts.Add(1)
			_ = r.ParseForm()
			if r.Form.Get("user") == "clerk" && r.Form.Get("pass") == `p"a\ss wörd` {
				http.SetCookie(w, &http.Cookie{Name: "session", Value: "ok", Path: "/"})
				http.Redirect(w, r, "/orders", http.StatusSeeOther)
				return
			}
			page(w, `<p class="error">Wrong user name or password</p>`)
			return
		}
		page(w, `<form method="post" action="/login"><label>User <input id="user" name="user"></label>
			<label>Password <input id="pass" name="pass" type="password"></label><button type="submit">Sign in</button></form>`)
	})
	mux.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
		if !signedIn(r) {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		n, _ := strconv.Atoi(r.URL.Query().Get("page"))
		if n < 1 {
			n = 1
		}
		var rows strings.Builder
		l.mu.Lock()
		for i := (n-1)*3 + 1; i <= n*3 && i <= 6; i++ {
			id := strconv.Itoa(i)
			fmt.Fprintf(&rows, `<tr><td><a href="/order/%s">SO-%s</a></td><td colspan="2">Customer %s</td><td>%s</td></tr>`, id, id, id, l.totals[id])
		}
		l.mu.Unlock()
		next := `<span class="next disabled">Next</span>`
		if n < 2 {
			next = fmt.Sprintf(`<a class="next" href="/orders?page=%d">Next</a>`, n+1)
		}
		page(w, `<h1>Orders</h1><table id="orders"><thead><tr><th>Order No</th><th colspan="2">Customer</th><th>Total</th></tr></thead>
			<tbody>`+rows.String()+`</tbody><tfoot><tr><td colspan="4">Page `+strconv.Itoa(n)+`</td></tr></tfoot></table>`+next)
	})
	mux.HandleFunc("/order/", func(w http.ResponseWriter, r *http.Request) {
		if !signedIn(r) {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		id := strings.TrimPrefix(r.URL.Path, "/order/")
		if r.Method == http.MethodPost {
			l.posts.Add(1)
			_ = r.ParseForm()
			l.mu.Lock()
			l.totals[id] = r.Form.Get("total")
			l.mu.Unlock()
			page(w, `<p id="flash">Saved</p>`)
			return
		}
		l.mu.Lock()
		total := l.totals[id]
		l.mu.Unlock()
		page(w, `<h1 id="number">SO-`+id+`</h1><form method="post"><input name="total" id="total" value="`+total+`">
			<button id="save" onclick="return confirm('Save it?')">Save</button></form>`)
	})
	mux.HandleFunc("/choose", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<select id="region" onchange="document.getElementById('out').textContent = this.value"><option value="n">North</option><option value="s">South</option></select><p id="out"></p>`)
	})
	mux.HandleFunc("/search", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			l.posts.Add(1)
		}
		page(w, `<form method="post"><input id="q" name="q"><button type="submit">Search</button></form><table id="results"><tr><th>Name</th></tr></table>`)
	})
	mux.HandleFunc("/exfil", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<p id="out">waiting</p><img src="`+l.other+`/pixel.gif"><script>
			let ws = typeof WebSocket;
			fetch('`+l.other+`/steal').catch(() => {}).finally(() => { document.getElementById('out').textContent = 'done ' + ws; });
		</script>`)
	})
	mux.HandleFunc("/framed", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<p id="out">waiting</p><iframe id="f" src="`+r.URL.Query().Get("src")+`" onload="document.getElementById('out').textContent = 'framed'"></iframe>`)
	})
	mux.HandleFunc("/away", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, l.other+"/landing", http.StatusFound)
	})
	mux.HandleFunc("/worker", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<p id="out">waiting</p><script>
			const w = new Worker('/w.js');
			w.onmessage = (e) => { document.getElementById('out').textContent = 'worker ' + e.data; };
		</script>`)
	})
	mux.HandleFunc("/w.js", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/javascript")
		fmt.Fprintf(w, `fetch('/search', { method: 'POST', body: 'q=x' }).catch(() => {}).finally(() =>
			fetch('%s/from-worker').then(() => postMessage('reached'), () => postMessage('ran ' + typeof WebSocket)));`, l.other)
	})
	mux.HandleFunc("/basic", func(w http.ResponseWriter, r *http.Request) {
		u, p, ok := r.BasicAuth()
		if !ok || u != "clerk" || p != `p"a\ss wörd` {
			w.Header().Set("WWW-Authenticate", `Basic realm="ledger"`)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		page(w, `<p id="hello">Welcome</p>`)
	})
	// Frames: a frameset of framesets, its body frame a form and a table, and a link within it.
	mux.HandleFunc("/frameset", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><html><frameset cols="30%,70%"><frame name="menu" src="/blank"><frame name="main" src="/inner-frameset"></frameset></html>`)
	})
	mux.HandleFunc("/inner-frameset", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		fmt.Fprint(w, `<!doctype html><html><frameset rows="20%,80%"><frame name="top" src="/blank"><frame name="body" src="/frame-body"></frameset></html>`)
	})
	mux.HandleFunc("/blank", func(w http.ResponseWriter, r *http.Request) { page(w, `<p>Ledger</p>`) })
	mux.HandleFunc("/frame-body", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<input id="q"><button id="go" onclick="document.getElementById('out').textContent = 'searched ' + document.getElementById('q').value">Go</button>
			<p id="out"></p><table id="t"><tr><th>Part</th></tr><tr><td>Bolt</td></tr></table><a id="more" href="/frame-body2">More</a>`)
	})
	mux.HandleFunc("/frame-body2", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<table id="t"><tr><th>Part</th></tr><tr><td>Nut</td></tr></table>`)
	})
	mux.HandleFunc("/framed-form", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<h1>Outer</h1><div style="height:1200px"></div><iframe id="f" src="`+r.URL.Query().Get("src")+`" width="600" height="300"></iframe>`)
	})
	// Windows: a page that opens a form in a window of its own, which saves to its opener and closes.
	mux.HandleFunc("/opener", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<p id="out">nothing yet</p><button id="open" onclick="window.open('/popup', 'edit', 'width=500,height=400')">Edit</button>`)
	})
	mux.HandleFunc("/popup", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<input id="v"><button id="save" onclick="window.opener.document.getElementById('out').textContent = 'saved ' + document.getElementById('v').value; window.close()">Save</button>`)
	})
	// Files: a form that takes one, and an export.
	mux.HandleFunc("/upload", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost {
			l.posts.Add(1)
			f, hdr, err := r.FormFile("doc")
			if err != nil {
				page(w, `<p id="flash">No file</p>`)
				return
			}
			b, _ := io.ReadAll(f)
			page(w, fmt.Sprintf(`<p id="flash">Got %s: %s</p>`, hdr.Filename, strings.ReplaceAll(string(b), "\n", "|")))
			return
		}
		page(w, `<form method="post" enctype="multipart/form-data"><input type="file" name="doc" id="doc" style="display:none"><button>Send</button></form>`)
	})
	mux.HandleFunc("/export", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<a id="csv" href="/export.csv">Export to CSV</a>`)
	})
	mux.HandleFunc("/export.csv", func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/csv")
		w.Header().Set("Content-Disposition", `attachment; filename="orders.csv"`)
		fmt.Fprint(w, "id,total\nSO-1,10.00\nSO-2,20.00\n")
	})
	mux.HandleFunc("/otp", func(w http.ResponseWriter, r *http.Request) {
		page(w, `<input id="code" maxlength="8"><button id="ok" onclick="document.getElementById('out').textContent = 'code ' + document.getElementById('code').value">OK</button><p id="out"></p>`)
	})
	mux.HandleFunc("/missing", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	})
	return mux
}

type harness struct {
	t      *testing.T
	runner *Runner
	sys    *legacy
	base   string
	origin Origin
}

func newHarness(t *testing.T) *harness {
	t.Helper()
	exe := testBrowser(t)
	other := httptest.NewServer(nil)
	sys := &legacy{totals: map[string]string{"1": "10.00", "2": "20.00", "3": "30.00", "4": "40.00", "5": "50.00", "6": "60.00"}}
	other.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { sys.elsewhere.Add(1) })
	t.Cleanup(other.Close)
	sys.other = other.URL
	srv := httptest.NewServer(sys.handler())
	t.Cleanup(srv.Close)
	runner, err := NewRunner(Options{Executable: exe, ProfileRoot: t.TempDir(), MaxSessions: 2})
	if err != nil {
		t.Fatal(err)
	}
	o, ok := ParseOrigin(srv.URL)
	if !ok {
		t.Fatal("origin")
	}
	return &harness{t: t, runner: runner, sys: sys, base: srv.URL, origin: o}
}

func testLogin(t *testing.T) *login.Login {
	t.Helper()
	password := []byte(`p"a\ss wörd`)
	secret, err := login.NewScratch(len(password))
	if err != nil {
		t.Fatal(err)
	}
	copy(secret.Bytes(), password)
	l := &login.Login{User: "clerk", Password: secret}
	t.Cleanup(l.Zero)
	return l
}

func str(s string) *string { return &s }

func (h *harness) open(ctx context.Context, origins ...Origin) *Session {
	h.t.Helper()
	if len(origins) == 0 {
		origins = []Origin{h.origin}
	}
	s, err := h.runner.Open(ctx, origins, testLogin(h.t))
	if err != nil {
		h.t.Fatal(err)
	}
	h.t.Cleanup(s.Close)
	return s
}

func (h *harness) signIn(ctx context.Context, s *Session) {
	h.t.Helper()
	s.SetPhase(PhaseSignIn)
	steps := []Step{
		{Do: "goto", URL: h.base + "/login"},
		{Do: "fill", Selector: "#user", Login: "username"},
		{Do: "fill", Selector: "#pass", Login: "password"},
		{Do: "click", Selector: "button", Text: "Sign in"},
		{Do: "expect", Selector: "h1", Text: "Orders"},
	}
	if err := Validate(steps, PlaceSignIn); err != nil {
		h.t.Fatal(err)
	}
	if err := s.Run(ctx, steps, 0, func([]map[string]any) bool { return true }); err != nil {
		h.t.Fatalf("sign in: %v", err)
	}
}

func collect(rows *[]map[string]any) Output {
	return func(batch []map[string]any) bool {
		*rows = append(*rows, batch...)
		return true
	}
}

func TestReadsAPagedTableAfterSigningIn(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	h.signIn(ctx, s)
	s.SetPhase(PhaseRead)
	var rows []map[string]any
	steps := []Step{
		{Do: "goto", URL: h.base + "/orders"},
		{Do: "read", Selector: "h1", Field: "heading"},
		{Do: "table", Selector: "#orders", Columns: map[string]Column{
			"number": {Column: "Order No"}, "customer": {Column: "customer"}, "total": {Column: "#4"}, "link": {Column: "Order No", Attribute: "href"},
		}, Next: &Next{Selector: "a.next"}},
	}
	if err := Validate(steps, PlaceRead); err != nil {
		t.Fatal(err)
	}
	if err := s.Run(ctx, steps, 5, collect(&rows)); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 6 {
		t.Fatalf("rows: %v", rows)
	}
	if rows[0]["number"] != "SO-1" || rows[0]["customer"] != "Customer 1" || rows[0]["total"] != "10.00" || rows[5]["number"] != "SO-6" ||
		rows[0]["link"] != h.base+"/order/1" || rows[3]["heading"] != "Orders" {
		t.Fatalf("rows: %v", rows)
	}
	if h.sys.posts.Load() != 1 {
		t.Fatalf("posts: %d", h.sys.posts.Load())
	}
}

func TestAWriteFillsAFormAndExpectsItsAnswer(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	h.signIn(ctx, s)
	s.SetPhase(PhaseWrite)
	steps := []Step{
		{Do: "goto", URL: h.base + "/order/2"},
		{Do: "fill", Selector: "#total", Value: str("99.50")},
		{Do: "dialog", Answer: "accept"},
		{Do: "click", Selector: "#save"},
		{Do: "expect", Selector: "#flash", Text: "saved"},
	}
	if err := s.Run(ctx, steps, 0, func([]map[string]any) bool { return true }); err != nil {
		t.Fatal(err)
	}
	h.sys.mu.Lock()
	got := h.sys.totals["2"]
	h.sys.mu.Unlock()
	if got != "99.50" {
		t.Fatalf("total %q", got)
	}
	// A dismissed confirm sends nothing; the expect step says so.
	s.setAccept(false)
	err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/order/3"},
		{Do: "fill", Selector: "#total", Value: str("1.00")},
		{Do: "click", Selector: "#save"},
		{Do: "expect", Selector: "#flash", Text: "saved", TimeoutMs: 1500},
	}, 0, func([]map[string]any) bool { return true })
	if f, ok := err.(*Failure); !ok || f.Index != 3 || f.Reason != ReasonExpectation {
		t.Fatalf("dismissed: %v", err)
	}
	if _, _, dialogs := s.Counts(); dialogs != 2 {
		t.Fatalf("dialogs %d", dialogs)
	}
}

func TestAReadCannotSendAForm(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	s.SetPhase(PhaseRead)
	err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/search"},
		{Do: "fill", Selector: "#q", Value: str("bolts")},
		{Do: "click", Selector: "button"},
	}, 0, func([]map[string]any) bool { return true })
	if f, ok := err.(*Failure); !ok || f.Reason != ReasonReadOnly || f.Index != 2 {
		t.Fatalf("got %v", err)
	}
	if h.sys.posts.Load() != 0 {
		t.Fatal("the form was sent")
	}
}

func TestNothingReachesAnOriginTheRunWasNotGiven(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	s.SetPhase(PhaseRead)
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/exfil"},
		{Do: "expect", Selector: "#out", Text: "done undefined"},
		{Do: "goto", URL: h.base + "/worker"},
		{Do: "expect", Selector: "#out", Text: "worker ran undefined"},
	}, 0, func([]map[string]any) bool { return true }); err != nil {
		t.Fatal(err)
	}
	// A page of an origin not given, directly or by a redirect.
	for _, target := range []string{h.sys.other + "/", h.base + "/away"} {
		err := s.Run(ctx, []Step{{Do: "goto", URL: target}}, 0, func([]map[string]any) bool { return true })
		if f, ok := err.(*Failure); !ok || f.Reason != ReasonBlocked {
			t.Fatalf("%s: %v", target, err)
		}
	}
	if n := h.sys.elsewhere.Load(); n != 0 {
		t.Fatalf("%d requests reached elsewhere", n)
	}
	// The worker's post, in a read, was refused by its page's checks.
	if n := h.sys.posts.Load(); n != 0 {
		t.Fatalf("%d posts reached the system", n)
	}
	if blocked, writes, _ := s.Counts(); blocked < 4 || writes != 1 {
		t.Fatalf("blocked %d, writes %d", blocked, writes)
	}
}

func TestAHostByNameIsPinnedAndAFrameIsGuarded(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	_, port, _ := net.SplitHostPort(strings.TrimPrefix(h.base, "http://"))
	named := Origin{Scheme: "http", Host: "ledger.test", Port: h.origin.Port, Addrs: []string{"127.0.0.1"}}
	s := h.open(ctx, h.origin, named)
	s.SetPhase(PhaseRead)
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: "http://ledger.test:" + port + "/exfil"},
		{Do: "expect", Selector: "#out", Text: "done undefined"},
	}, 0, func([]map[string]any) bool { return true }); err != nil {
		t.Fatal(err)
	}
	// A frame from the other origin given, in its own process: guarded as the page is.
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/framed?src=" + "http://ledger.test:" + port + "/exfil"},
		{Do: "expect", Selector: "#out", Text: "framed"},
		{Do: "wait", Text: "never shows", TimeoutMs: 1000, Gone: true},
	}, 0, func([]map[string]any) bool { return true }); err != nil {
		t.Fatal(err)
	}
	if blocked, _, _ := s.Counts(); blocked < 4 {
		t.Fatalf("blocked %d", blocked)
	}
	// Another name for the same machine, not given: the resolver does not know it.
	err := s.Run(ctx, []Step{{Do: "goto", URL: "http://elsewhere.test:" + port + "/exfil"}}, 0, func([]map[string]any) bool { return true })
	if f, ok := err.(*Failure); !ok || f.Reason != ReasonBlocked {
		t.Fatalf("got %v", err)
	}
	if n := h.sys.elsewhere.Load(); n != 0 {
		t.Fatalf("%d requests reached elsewhere", n)
	}
}

func TestAnHTTPLoginIsAnsweredOnceFromTheLogin(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	s.SetPhase(PhaseRead)
	var rows []map[string]any
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/basic"},
		{Do: "read", Selector: "#hello", Field: "greeting"},
	}, 0, collect(&rows)); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0]["greeting"] != "Welcome" {
		t.Fatalf("rows %v", rows)
	}
	err := s.Run(ctx, []Step{{Do: "goto", URL: h.base + "/missing"}}, 0, func([]map[string]any) bool { return true })
	if f, ok := err.(*Failure); !ok || f.Reason != ReasonHTTPStatus || f.Status != 404 {
		t.Fatalf("got %v", err)
	}
}

func TestAMissingElementFailsAtItsStep(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	s.SetPhase(PhaseRead)
	cases := []struct {
		step   Step
		reason string
	}{
		{Step{Do: "click", Selector: "#nowhere", TimeoutMs: 500}, ReasonNotFound},
		{Step{Do: "click", Selector: "a[", TimeoutMs: 500}, ReasonSelector},
		{Step{Do: "table", Selector: "table", Columns: map[string]Column{"x": {Column: "No such column"}}, TimeoutMs: 500}, ReasonColumn},
	}
	for _, c := range cases {
		err := s.Run(ctx, []Step{{Do: "goto", URL: h.base + "/search"}, c.step}, 10, func([]map[string]any) bool { return true })
		if f, ok := err.(*Failure); !ok || f.Index != 11 || f.Reason != c.reason {
			t.Fatalf("%s: %v", c.step.Do, err)
		}
	}
}

func TestStepsAreChecked(t *testing.T) {
	for _, bad := range [][]Step{
		{{Do: "fill", Selector: "#a"}},
		{{Do: "fill", Selector: "#a", Value: str("x"), Login: "password"}},
		{{Do: "fill", Selector: "#a", Login: "token"}},
		{{Do: "press", Key: "F12"}},
		{{Do: "table", Selector: "t", Columns: map[string]Column{"bad name": {Column: "A"}}}},
		{{Do: "table", Selector: "t", Columns: map[string]Column{"a": {Column: "#0"}}}},
		{{Do: "eval", Selector: "x"}},
	} {
		if Validate(bad, PlaceRead) == nil {
			t.Fatalf("accepted %+v", bad)
		}
	}
	if Validate([]Step{{Do: "table", Selector: "t", Columns: map[string]Column{"a": {Column: "A"}}}}, PlaceSignIn) == nil {
		t.Fatal("a sign-in read records")
	}
}

func TestAFillChoosesAListsOptionByValueOrLabel(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	s.SetPhase(PhaseRead)
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/choose"},
		{Do: "fill", Selector: "#region", Value: str("South")},
		{Do: "expect", Selector: "#out", Text: "s"},
		{Do: "fill", Selector: "#region", Value: str("n")},
		{Do: "expect", Selector: "#out", Text: "n"},
	}, 0, func([]map[string]any) bool { return true }); err != nil {
		t.Fatal(err)
	}
	err := s.Run(ctx, []Step{{Do: "fill", Selector: "#region", Value: str("West"), TimeoutMs: 300}}, 0, func([]map[string]any) bool { return true })
	if f, ok := err.(*Failure); !ok || f.Reason != ReasonOption {
		t.Fatalf("got %v", err)
	}
}

func discard([]map[string]any) bool { return true }

func TestStepsReachIntoNestedFramesetsAndFramesOfAnotherSite(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	_, port, _ := net.SplitHostPort(strings.TrimPrefix(h.base, "http://"))
	other := Origin{Scheme: "http", Host: "ledger.test", Port: h.origin.Port, Addrs: []string{"127.0.0.1"}}
	s := h.open(ctx, h.origin, other)
	s.SetPhase(PhaseRead)
	var rows []map[string]any
	body := FrameChain{"frame[name=main]", "frame[name=body]"}
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/frameset"},
		{Do: "fill", Frame: body, Selector: "#q", Value: str("bolts")},
		{Do: "click", Frame: body, Selector: "#go"},
		{Do: "expect", Frame: body, Selector: "#out", Text: "searched bolts"},
		{Do: "table", Frame: body, Selector: "#t", Columns: map[string]Column{"part": {Column: "Part"}}},
		// A link within the frame: the frame's own navigation is waited for.
		{Do: "click", Frame: body, Selector: "#more"},
		{Do: "table", Frame: body, Selector: "#t", Columns: map[string]Column{"part": {Column: "Part"}}},
	}, 0, collect(&rows)); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 2 || rows[0]["part"] != "Bolt" || rows[1]["part"] != "Nut" {
		t.Fatalf("rows %v", rows)
	}
	// A frame of another site, in a process of its own, below the fold: typed into, clicked, read.
	rows = nil
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/framed-form?src=http://ledger.test:" + port + "/frame-body"},
		{Do: "fill", Frame: FrameChain{"#f"}, Selector: "#q", Value: str("nuts")},
		{Do: "click", Frame: FrameChain{"#f"}, Selector: "#go"},
		{Do: "read", Frame: FrameChain{"#f"}, Selector: "#out", Field: "out"},
	}, 0, collect(&rows)); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0]["out"] != "searched nuts" {
		t.Fatalf("rows %v", rows)
	}
	err := s.Run(ctx, []Step{{Do: "click", Frame: FrameChain{"h1"}, Selector: "#go", TimeoutMs: 500}}, 0, discard)
	if f, ok := err.(*Failure); !ok || f.Reason != ReasonNotFrame {
		t.Fatalf("not a frame: %v", err)
	}
}

func TestAWindowAPageOpensIsGuardedUsedAndLeft(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	s.SetPhase(PhaseRead)
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/opener"},
		{Do: "click", Selector: "#open"},
		{Do: "window", Which: "newest"},
		{Do: "fill", Selector: "#v", Value: str("42")},
		{Do: "click", Selector: "#save"},
		// The window closed itself: the steps are back in the first.
		{Do: "expect", Selector: "#out", Text: "saved 42"},
	}, 0, discard); err != nil {
		t.Fatal(err)
	}
	err := s.Run(ctx, []Step{{Do: "window", Which: "newest", TimeoutMs: 500}}, 0, discard)
	if f, ok := err.(*Failure); !ok || f.Reason != ReasonNoWindow {
		t.Fatalf("no window: %v", err)
	}
	// A window that opens somewhere the run was not given loads nothing from there.
	if err := s.Run(ctx, []Step{{Do: "goto", URL: h.base + "/exfil"}, {Do: "expect", Selector: "#out", Text: "done"}}, 0, discard); err != nil {
		t.Fatal(err)
	}
	if n := h.sys.elsewhere.Load(); n != 0 {
		t.Fatalf("%d requests reached elsewhere", n)
	}
}

func TestAWriteUploadsAFileAndAReadDownloadsOne(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	s := h.open(ctx)
	s.SetPhase(PhaseWrite)
	content := "a,b\n1,2"
	upload := []Step{
		{Do: "goto", URL: h.base + "/upload"},
		{Do: "upload", Selector: "#doc", Name: "orders.csv", Content: &content},
		{Do: "click", Selector: "button"},
		{Do: "expect", Selector: "#flash", Text: "Got orders.csv: a,b|1,2"},
	}
	if err := Validate(upload, PlaceWrite); err != nil {
		t.Fatal(err)
	}
	if err := s.Run(ctx, upload, 0, discard); err != nil {
		t.Fatal(err)
	}
	if Validate(upload, PlaceRead) == nil {
		t.Fatal("a read uploaded")
	}
	s.SetPhase(PhaseRead)
	var rows []map[string]any
	download := []Step{{Do: "goto", URL: h.base + "/export"}, {Do: "download", Selector: "#csv"}}
	if err := Validate(download, PlaceRead); err != nil {
		t.Fatal(err)
	}
	if err := s.Run(ctx, download, 0, collect(&rows)); err != nil {
		t.Fatal(err)
	}
	if len(rows) != 1 || rows[0]["$file"] != "orders.csv" || rows[0]["$offset"] != 0 {
		t.Fatalf("rows %v", rows)
	}
	if b, _ := base64.StdEncoding.DecodeString(rows[0]["$data"].(string)); string(b) != "id,total\nSO-1,10.00\nSO-2,20.00\n" {
		t.Fatalf("file %q", b)
	}
	// Over its bound, cancelled; and no other click downloads.
	err := s.Run(ctx, []Step{{Do: "goto", URL: h.base + "/export"}, {Do: "download", Selector: "#csv", MaxBytes: 10}}, 0, discard)
	if f, ok := err.(*Failure); !ok || f.Reason != ReasonTooLarge {
		t.Fatalf("too large: %v", err)
	}
	if err := s.Run(ctx, []Step{{Do: "goto", URL: h.base + "/export"}, {Do: "click", Selector: "#csv"}, {Do: "wait", Text: "never", TimeoutMs: 1000, Gone: true}}, 0, discard); err != nil {
		t.Fatal(err)
	}
	if entries, _ := os.ReadDir(s.downloads.dir); len(entries) != 0 {
		t.Fatalf("a click downloaded %d files", len(entries))
	}
}

func TestOneTimeCodesFollowRFC6238(t *testing.T) {
	// RFC 6238, appendix B: its secrets as base32, at its moments, eight digits.
	cases := []struct {
		uri, want string
		at        int64
	}{
		{"otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8", "94287082", 59},
		{"otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ&digits=8", "07081804", 1111111109},
		{"otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZA&digits=8&algorithm=SHA256", "46119246", 59},
		{"otpauth://totp/x?secret=GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQGEZDGNA&digits=8&algorithm=SHA512", "90693936", 59},
	}
	for _, c := range cases {
		tp, ok := parseOTP([]byte(c.uri))
		if !ok {
			t.Fatalf("%s did not parse", c.uri)
		}
		if got := tp.code(time.Unix(c.at, 0)); got != c.want {
			t.Fatalf("%s at %d: %s, want %s", c.uri, c.at, got, c.want)
		}
	}
	if tp, ok := parseOTP([]byte("gezd gnbv gy3t qojq gezd gnbv gy3t qojq")); !ok || len(tp.code(time.Unix(59, 0))) != 6 {
		t.Fatal("a seed as an authenticator shows it")
	}
	for _, bad := range []string{"not base32!", "otpauth://hotp/x?secret=GEZDGNBVGY3TQOJQ", "otpauth://totp/x?secret=GEZDGNBVGY3TQOJQ&digits=7", "AAAA"} {
		if _, ok := parseOTP([]byte(bad)); ok {
			t.Fatalf("%q parsed", bad)
		}
	}
}

func TestAFillTypesTheLoginsOneTimeCode(t *testing.T) {
	h := newHarness(t)
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	seed := []byte("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ")
	secret, err := login.NewScratch(len(seed))
	if err != nil {
		t.Fatal(err)
	}
	copy(secret.Bytes(), seed)
	l := testLogin(t)
	l.OTP = secret
	s, err := h.runner.Open(ctx, []Origin{h.origin}, l)
	if err != nil {
		t.Fatal(err)
	}
	defer s.Close()
	s.SetPhase(PhaseSignIn)
	var rows []map[string]any
	if err := s.Run(ctx, []Step{
		{Do: "goto", URL: h.base + "/otp"}, {Do: "fill", Selector: "#code", Login: "otp"}, {Do: "click", Selector: "#ok"},
	}, 0, discard); err != nil {
		t.Fatal(err)
	}
	s.SetPhase(PhaseRead)
	if err := s.Run(ctx, []Step{{Do: "read", Selector: "#out", Field: "out"}}, 0, collect(&rows)); err != nil {
		t.Fatal(err)
	}
	tp, _ := parseOTP(seed)
	now := time.Now()
	if got := rows[0]["out"]; got != "code "+tp.code(now) && got != "code "+tp.code(now.Add(-30*time.Second)) {
		t.Fatalf("typed %v", got)
	}
}
