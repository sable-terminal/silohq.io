package work

import (
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	web "silohq.io/agent/internal/browser"
	"silohq.io/agent/internal/grant"
	"silohq.io/agent/internal/login"
)

func hostBrowser(t *testing.T) string {
	t.Helper()
	candidates := []string{os.Getenv("SILO_TEST_BROWSER")}
	if runtime.GOOS == "darwin" {
		candidates = append(candidates, "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome")
	} else {
		candidates = append(candidates, "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome")
	}
	for _, c := range candidates {
		if info, err := os.Stat(c); c != "" && err == nil && !info.IsDir() {
			return c
		}
	}
	t.Skip("no browser on this host (set SILO_TEST_BROWSER)")
	return ""
}

// ledgerApp is a system with no API: a login form, a table of orders and an order's form.
func ledgerApp(t *testing.T) (*httptest.Server, *sync.Map) {
	t.Helper()
	totals := &sync.Map{}
	for i := 1; i <= 5; i++ {
		totals.Store(fmt.Sprint(i), fmt.Sprintf("%d.00", i*10))
	}
	page := func(w http.ResponseWriter, body string) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		fmt.Fprintf(w, "<!doctype html><html><body>%s</body></html>", body)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("/login", func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.ParseForm() == nil && r.Form.Get("user") == "clerk" && r.Form.Get("pass") == "s3cret!" {
			http.SetCookie(w, &http.Cookie{Name: "s", Value: "ok", Path: "/"})
			http.Redirect(w, r, "/orders", http.StatusSeeOther)
			return
		}
		page(w, `<form method="post"><input id="user" name="user"><input id="pass" name="pass" type="password"><button>Sign in</button></form>`)
	})
	mux.HandleFunc("/orders", func(w http.ResponseWriter, r *http.Request) {
		var rows strings.Builder
		for i := 1; i <= 5; i++ {
			v, _ := totals.Load(fmt.Sprint(i))
			fmt.Fprintf(&rows, "<tr><td>SO-%d</td><td>%s</td></tr>", i, v)
		}
		page(w, `<table id="orders"><tr><th>Order</th><th>Total</th></tr>`+rows.String()+`</table>`)
	})
	mux.HandleFunc("/order/", func(w http.ResponseWriter, r *http.Request) {
		if c, err := r.Cookie("s"); err != nil || c.Value != "ok" {
			http.Redirect(w, r, "/login", http.StatusSeeOther)
			return
		}
		id := strings.TrimPrefix(r.URL.Path, "/order/")
		if r.Method == http.MethodPost && r.ParseForm() == nil {
			totals.Store(id, r.Form.Get("total"))
			page(w, `<p id="flash">Saved SO-`+id+`</p><span id="ref">REF-`+id+`</span>`)
			return
		}
		v, _ := totals.Load(id)
		page(w, fmt.Sprintf(`<form method="post"><input id="total" name="total" value="%s"><button id="save">Save</button></form>`, v))
	})
	srv := httptest.NewServer(mux)
	t.Cleanup(srv.Close)
	return srv, totals
}

func browserHandler(t *testing.T, targets ...string) (*Browser, *ecdh.PrivateKey) {
	t.Helper()
	runner, err := web.NewRunner(web.Options{Executable: hostBrowser(t), ProfileRoot: t.TempDir(), MaxSessions: 2})
	if err != nil {
		t.Fatal(err)
	}
	sealing, _ := ecdh.P256().GenerateKey(rand.Reader)
	opener, err := login.NewOpener(testAgentID, testOrgID, append([]byte{0x10}, sealing.Bytes()...))
	if err != nil {
		t.Fatal(err)
	}
	return NewBrowser(runner, opener, mustTargets(t, targets...)), sealing
}

func signInSteps(base string) []web.Step {
	return []web.Step{
		{Do: "goto", URL: base + "/login"},
		{Do: "fill", Selector: "#user", Login: "username"},
		{Do: "fill", Selector: "#pass", Login: "password"},
		{Do: "click", Selector: "button"},
	}
}

func newWorkID() string {
	return fmt.Sprintf("0190f4a8-0000-7000-8000-%012d", time.Now().UnixNano()%1_000_000_000_000)
}

func TestBrowserReadsRecordsAfterSigningIn(t *testing.T) {
	srv, _ := ledgerApp(t)
	b, sealing := browserHandler(t, "127.0.0.1")
	id := newWorkID()
	out := runWork(t, b.Run, browserRun{
		ConnectionID: testConnID, Origins: []string{srv.URL}, MaxRows: 3,
		SignIn: signInSteps(srv.URL),
		Steps: []web.Step{
			{Do: "goto", URL: srv.URL + "/orders"},
			{Do: "table", Selector: "#orders", Columns: map[string]web.Column{"order": {Column: "Order"}, "total": {Column: "Total"}}},
		},
		Credential: sealSFTP(t, sealing.PublicKey(), map[string]any{"username": "clerk", "password": "s3cret!"}, id),
	}, id)
	last := out[len(out)-1]
	if last["type"] != "done" || last["rowCount"] != float64(3) || last["truncated"] != true {
		t.Fatalf("frames %v", out)
	}
	rows := out[0]["rows"].([]any)
	if first := rows[0].(map[string]any); first["order"] != "SO-1" || first["total"] != "10.00" {
		t.Fatalf("rows %v", rows)
	}
}

func TestBrowserRefusesWhatItWasNotGiven(t *testing.T) {
	srv, _ := ledgerApp(t)
	b, _ := browserHandler(t, "127.0.0.1")
	read := func(origins []string, steps []web.Step) map[string]any {
		out := runWork(t, b.Run, browserRun{ConnectionID: testConnID, Origins: origins, MaxRows: 10, Steps: steps}, newWorkID())
		return out[len(out)-1]
	}
	// A host the owner does not allow.
	if got := read([]string{"http://10.9.9.9"}, []web.Step{{Do: "goto", URL: "http://10.9.9.9/"}}); got["category"] != "target_refused" {
		t.Fatalf("target: %v", got)
	}
	// A page of an origin the work does not name.
	if got := read([]string{srv.URL}, []web.Step{{Do: "goto", URL: "http://127.0.0.1:1/"}}); got["category"] != "integrity" {
		t.Fatalf("origin: %v", got)
	}
	// A step that fails: its index, among every step sent, and why.
	got := read([]string{srv.URL}, []web.Step{{Do: "goto", URL: srv.URL + "/orders"}, {Do: "click", Selector: "#nowhere", TimeoutMs: 300}})
	if got["category"] != "step_failed" || got["reason"] != "not_found" || got["index"] != float64(1) {
		t.Fatalf("step: %v", got)
	}
	// An HTTP error, with its status.
	got = read([]string{srv.URL}, []web.Step{{Do: "goto", URL: srv.URL + "/nothing-here"}})
	if got["category"] != "step_failed" || got["reason"] != "http_status" || got["httpStatus"] != float64(404) {
		t.Fatalf("status: %v", got)
	}
	// No browser configured on this host.
	none := NewBrowser(nil, nil, mustTargets(t, "127.0.0.1"))
	out := runWork(t, none.Run, browserRun{ConnectionID: testConnID, Origins: []string{srv.URL}, MaxRows: 1, Steps: []web.Step{{Do: "goto", URL: srv.URL}}}, newWorkID())
	if out[0]["category"] != "source_unreachable" || out[0]["reason"] != "no_browser" {
		t.Fatalf("no browser: %v", out)
	}
}

func TestBrowserWritesOnlyOnItsGrant(t *testing.T) {
	srv, totals := ledgerApp(t)
	b, sealing := browserHandler(t, "127.0.0.1")
	signer := newHTTPSigner(t)
	verifier, err := grant.NewVerifier(signer.pem, testOrgID)
	if err != nil {
		t.Fatal(err)
	}
	statements := []browserStatement{
		{Key: "sign_in", SignIn: true, Steps: signInSteps(srv.URL)},
		{Key: "w1", Steps: []web.Step{
			{Do: "goto", URL: srv.URL + "/order/2"},
			{Do: "fill", Selector: "#total", Value: strPtr("77.70")},
			{Do: "click", Selector: "#save"},
			{Do: "expect", Selector: "#flash", Text: "Saved SO-2"},
			{Do: "read", Selector: "#ref", Field: "reference"},
		}},
		{Key: "w2", Steps: []web.Step{
			{Do: "goto", URL: srv.URL + "/order/3"},
			{Do: "click", Selector: "#no-such-button", TimeoutMs: 300},
		}},
		{Key: "w3", Steps: []web.Step{{Do: "goto", URL: srv.URL + "/order/4"}}},
	}
	raw, _ := json.Marshal(statements)
	sum := sha256.Sum256(raw)
	now := time.Now().UTC()
	g := grant.Grant{Version: 1, GrantID: "01a1e000-0000-7000-8000-000000000327", OrganisationID: testOrgID,
		ActionID: "01a1e000-0000-7000-8000-00000000000d", ActionKind: "action", ConnectionID: testConnID, Object: "order", Statements: len(statements),
		PayloadSHA256: hex.EncodeToString(sum[:]), IssuedAt: now, ExpiresAt: now.Add(5 * time.Minute)}
	text, _ := json.Marshal(g)
	sig := ed25519.Sign(signer.key, append([]byte(grant.Prefix+"\x00"), text...))
	signed := &grant.Signed{Grant: string(text), KeyID: signer.keyID, Signature: base64.RawURLEncoding.EncodeToString(sig)}

	// Without a verifier, or a grant, nothing is written.
	id := newWorkID()
	out := runWork(t, b.Run, browserRun{ConnectionID: testConnID, Origins: []string{srv.URL}, Statements: raw, Grant: signed}, id)
	if out[0]["category"] != "grant_refused" {
		t.Fatalf("no verifier: %v", out)
	}
	b.Grants = verifier
	out = runWork(t, b.Run, browserRun{ConnectionID: testConnID, Origins: []string{srv.URL}, Statements: raw}, newWorkID())
	if out[0]["category"] != "grant_refused" || out[0]["reason"] != "unsigned" {
		t.Fatalf("unsigned: %v", out)
	}
	id = newWorkID()
	out = runWork(t, b.Run, browserRun{ConnectionID: testConnID, Origins: []string{srv.URL}, Statements: raw, Grant: signed,
		Credential: sealSFTP(t, sealing.PublicKey(), map[string]any{"username": "clerk", "password": "s3cret!"}, id)}, id)
	rows := out[0]["rows"].([]any)
	w1, w2, w3 := rows[0].(map[string]any), rows[1].(map[string]any), rows[2].(map[string]any)
	if w1["outcome"] != "applied" || w1["values"].(map[string]any)["reference"] != "REF-2" {
		t.Fatalf("w1 %v", w1)
	}
	if w2["outcome"] != "failed" || w2["reason"] != "not_found" || w2["index"] != float64(10) || w3["outcome"] != "not_attempted" {
		t.Fatalf("w2 %v, w3 %v", w2, w3)
	}
	if v, _ := totals.Load("2"); v != "77.70" {
		t.Fatalf("total %v", v)
	}
	// A grant runs once.
	out = runWork(t, b.Run, browserRun{ConnectionID: testConnID, Origins: []string{srv.URL}, Statements: raw, Grant: signed}, newWorkID())
	if out[0]["category"] != "grant_refused" {
		t.Fatalf("again: %v", out)
	}
}

func strPtr(s string) *string { return &s }

func TestBrowserOutlinesPagesForSiloToWriteFrom(t *testing.T) {
	srv, _ := ledgerApp(t)
	b, sealing := browserHandler(t, "127.0.0.1")
	// The sign-in page, before anything is known: a form with a password field.
	out := runWork(t, b.Outline, browserOutline{ConnectionID: testConnID, Origins: []string{srv.URL}, URLs: []string{srv.URL + "/login"}, SampleRows: 3}, newWorkID())
	page := out[0]["rows"].([]any)[0].(map[string]any)["outline"].(map[string]any)
	forms := page["forms"].([]any)
	fields := forms[0].(map[string]any)["fields"].([]any)
	if len(forms) != 1 || len(fields) != 2 || fields[1].(map[string]any)["type"] != "password" || fields[1].(map[string]any)["selector"] != "#pass" {
		t.Fatalf("forms %v", forms)
	}
	if _, ok := fields[1].(map[string]any)["value"]; ok {
		t.Fatal("an outline read a field's value")
	}
	// Signed in, the orders page: its table, its headers and a few rows.
	id := newWorkID()
	out = runWork(t, b.Outline, browserOutline{
		ConnectionID: testConnID, Origins: []string{srv.URL}, SignIn: signInSteps(srv.URL), URLs: []string{srv.URL + "/orders", srv.URL + "/nowhere"}, SampleRows: 2,
		Credential: sealSFTP(t, sealing.PublicKey(), map[string]any{"username": "clerk", "password": "s3cret!"}, id),
	}, id)
	rows := out[0]["rows"].([]any)
	table := rows[0].(map[string]any)["outline"].(map[string]any)["tables"].([]any)[0].(map[string]any)
	if table["selector"] != "#orders" || fmt.Sprint(table["headers"]) != "[Order Total]" || table["rows"] != float64(5) || len(table["sample"].([]any)) != 2 {
		t.Fatalf("table %v", table)
	}
	failed := out[1]["rows"].([]any)[0].(map[string]any)["failure"].(map[string]any)
	if failed["reason"] != "http_status" || failed["httpStatus"] != float64(404) {
		t.Fatalf("failure %v", failed)
	}
	if out[len(out)-1]["type"] != "done" {
		t.Fatalf("frames %v", out)
	}
}
