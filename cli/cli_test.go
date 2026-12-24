// The CLI against a stand-in Silo (DM8, ENG-729): a small specification of its own, so what the CLI does with any
// operation is checked here: fields sorted into path, query and body; typed fields; a keyed route given a key; exit
// codes by outcome; tables and JSON; paging; the specification kept by its ETag; organisations listed and chosen.
// tests/services/cli.test.ts runs the built binary against a real cell.

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
)

const standInSpec = `{
  "openapi": "3.1.0",
  "paths": {
    "/api/v1/widgets": {
      "get": {
        "operationId": "listWidgets", "tags": ["model"], "security": [{"bearer": ["model:read"]}], "x-silo-scope": "model:read",
        "parameters": [{"name": "limit", "in": "query", "schema": {"type": "integer"}}, {"name": "cursor", "in": "query", "schema": {"type": "string"}}],
        "responses": {"200": {"content": {"application/json": {"schema": {"$ref": "#/components/schemas/ListWidgetsResponse"}}}}}
      },
      "post": {
        "operationId": "createWidget", "tags": ["model"], "security": [{"bearer": ["model:write"]}], "x-silo-scope": "model:write",
        "parameters": [{"$ref": "#/components/parameters/IdempotencyKey"}],
        "requestBody": {"content": {"application/json": {"schema": {"type": "object"}}}},
        "responses": {"201": {"content": {"application/json": {"schema": {"type": "object"}}}}}
      }
    },
    "/api/v1/widgets/{widgetId}": {
      "get": {
        "operationId": "getWidget", "tags": ["model"], "security": [{"bearer": ["model:read"]}],
        "parameters": [{"name": "widgetId", "in": "path", "required": true, "schema": {"type": "string"}}],
        "responses": {"200": {"content": {"application/json": {"schema": {"type": "object"}}}}}
      }
    },
    "/api/v1/data-silo/statements": {
      "post": {
        "operationId": "runDataSiloStatement", "tags": ["data_silo"], "security": [{"bearer": ["data_silo:write"]}],
        "parameters": [{"$ref": "#/components/parameters/IdempotencyKey"}],
        "requestBody": {"content": {"application/json": {"schema": {"type": "object"}}}},
        "responses": {"201": {"content": {"application/json": {"schema": {"type": "object"}}}}}
      }
    },
    "/api/v1/data-silo/statements/{statementId}": {
      "get": {
        "operationId": "readDataSiloStatement", "tags": ["data_silo"], "security": [{"bearer": ["data_silo:read"]}],
        "parameters": [{"name": "statementId", "in": "path", "required": true, "schema": {"type": "string"}}],
        "responses": {"200": {"content": {"application/json": {"schema": {"type": "object"}}}}}
      }
    },
    "/api/v1/webhooks": {
      "get": {
        "operationId": "listWebhooks", "tags": ["actions"], "security": [{"bearer": ["actions:read"]}],
        "responses": {"200": {"content": {"application/json": {"schema": {"type": "object"}}}}}
      }
    }
  },
  "components": {
    "schemas": {
      "ListWidgetsResponse": {"type": "object", "properties": {"widgets": {"type": "array"}, "nextCursor": {"anyOf": [{"type": "string"}, {"type": "null"}]}}}
    }
  }
}`

type seen struct {
	method, path, query, key, auth, etag string
	body                                 map[string]any
}

type standIn struct {
	*httptest.Server
	mu   sync.Mutex
	seen []seen
}

func (s *standIn) last() seen {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.seen[len(s.seen)-1]
}

func newStandIn(t *testing.T) *standIn {
	s := &standIn{}
	s.Server = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		raw, _ := io.ReadAll(r.Body)
		var body map[string]any
		_ = json.Unmarshal(raw, &body)
		s.mu.Lock()
		s.seen = append(s.seen, seen{r.Method, r.URL.Path, r.URL.RawQuery, r.Header.Get("Idempotency-Key"), r.Header.Get("Authorization"), r.Header.Get("If-None-Match"), body})
		s.mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		refuse := func(status int, category, code string) {
			w.WriteHeader(status)
			fmt.Fprintf(w, `{"error":{"category":%q,"code":%q,"message":"refused","retryable":false}}`, category, code)
		}
		if r.URL.Path == "/api/v1/openapi.json" {
			if r.Header.Get("If-None-Match") == `"v1"` {
				w.WriteHeader(http.StatusNotModified)
				return
			}
			w.Header().Set("ETag", `"v1"`)
			fmt.Fprint(w, standInSpec)
			return
		}
		if r.Header.Get("Authorization") != "Bearer stand-in" {
			refuse(401, "unauthenticated", "auth.session_invalid")
			return
		}
		switch {
		case r.Method == "POST" && r.URL.Path == "/api/v1/widgets":
			w.WriteHeader(201)
			_ = json.NewEncoder(w).Encode(map[string]any{"id": "w-new", "received": body})
		case r.Method == "GET" && r.URL.Path == "/api/v1/widgets":
			pages := map[string]string{
				"":   `{"widgets":[{"id":"w1","name":"Pump","size":3},{"id":"w2","name":"Valve","size":5}],"nextCursor":"c2"}`,
				"c2": `{"widgets":[{"id":"w3","name":"Gauge","size":1}],"nextCursor":"c3"}`,
				"c3": `{"widgets":[],"nextCursor":null}`,
			}
			fmt.Fprint(w, pages[r.URL.Query().Get("cursor")])
		case r.URL.Path == "/api/v1/widgets/forbidden":
			refuse(403, "forbidden", "gateway.not_permitted")
		case strings.HasPrefix(r.URL.Path, "/api/v1/widgets/"):
			refuse(404, "not_found", "widget.not_found")
		case r.Method == "POST" && r.URL.Path == "/api/v1/data-silo/statements":
			w.WriteHeader(201)
			fmt.Fprint(w, `{"id":"s1","status":"queued","truncated":false}`)
		case r.URL.Path == "/api/v1/data-silo/statements/s1":
			s.mu.Lock()
			reads := 0
			for _, r := range s.seen {
				if r.path == "/api/v1/data-silo/statements/s1" {
					reads++
				}
			}
			s.mu.Unlock()
			if reads < 2 {
				fmt.Fprint(w, `{"statement":{"id":"s1","status":"running","truncated":false},"result":null}`)
				return
			}
			fmt.Fprint(w, `{"statement":{"id":"s1","status":"succeeded","truncated":true},"result":{"columns":[{"name":"region"},{"name":"n"}],"rows":[["north","4"],["south",null]],"engineMessage":null,"expiresAt":"2026-12-25T00:00:00Z"}}`)
		case r.URL.Path == "/api/v1/webhooks":
			fmt.Fprint(w, `{"webhooks":[{"id":"h1","name":"Plant feed","endpointUrl":"https://example.com/hook","status":"active","lastDelivery":{"status":"delivered","at":"2026-12-24T10:00:00Z"}}]}`)
		default:
			refuse(404, "not_found", "route.not_found")
		}
	}))
	t.Cleanup(s.Close)
	return s
}

// cli runs the CLI as a person would, in a config folder of its own: its exit code and what it printed.
func cli(t *testing.T, args ...string) (int, string, string) {
	t.Helper()
	var out, errOut bytes.Buffer
	code := run(args, strings.NewReader(""), &out, &errOut)
	return code, out.String(), errOut.String()
}

func withStandIn(t *testing.T) *standIn {
	s := newStandIn(t)
	t.Setenv("SILO_CONFIG_DIR", t.TempDir())
	t.Setenv("SILO_URL", s.URL)
	t.Setenv("SILO_TOKEN", "stand-in")
	t.Setenv("SILO_CLIENT_ID", "")
	t.Setenv("SILO_CLIENT_SECRET", "")
	return s
}

func TestFieldsGoToPathQueryOrBody(t *testing.T) {
	s := withStandIn(t)
	code, out, errOut := cli(t, "api", "createWidget", "-f", "name=Pump", "-F", "size=3", "-F", `tags=["a","b"]`, "-f", "meta.colour=red", "-F", "spare=null", "-o", "json")
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	got := s.last()
	want := map[string]any{"name": "Pump", "size": float64(3), "tags": []any{"a", "b"}, "meta": map[string]any{"colour": "red"}, "spare": nil}
	if fmt.Sprint(got.body) != fmt.Sprint(want) {
		t.Fatalf("body %v, want %v", got.body, want)
	}
	if len(got.key) < 16 {
		t.Fatalf("a keyed route is given an Idempotency-Key, got %q", got.key)
	}
	if !strings.Contains(out, `"id": "w-new"`) {
		t.Fatalf("JSON as Silo sent it, indented: %s", out)
	}
	if code, _, _ := cli(t, "api", "getWidget", "-f", "widgetId=w9"); code != exitNotFound {
		t.Fatalf("a path parameter from a field; not found is exit 5, got %d", code)
	}
	if p := s.last().path; p != "/api/v1/widgets/w9" {
		t.Fatalf("path %s", p)
	}
	cli(t, "api", "listWidgets", "-f", "limit=2")
	if q := s.last().query; q != "limit=2" {
		t.Fatalf("query %q", q)
	}
	if code, _, errOut := cli(t, "api", "listWidgets", "-f", "colour=red"); code != exitUsage || !strings.Contains(errOut, "takes no colour") {
		t.Fatalf("a field a route without a body does not take is a usage error: %d %s", code, errOut)
	}
	if code, _, errOut := cli(t, "api", "getWidget"); code != exitUsage || !strings.Contains(errOut, "needs widgetId") {
		t.Fatalf("a missing path parameter: %d %s", code, errOut)
	}
}

func TestExitCodesSayWhatHappened(t *testing.T) {
	withStandIn(t)
	cases := []struct {
		args []string
		want int
	}{
		{[]string{"api", "getWidget", "-f", "widgetId=forbidden"}, exitForbidden},
		{[]string{"api", "getWidget", "-f", "widgetId=gone"}, exitNotFound},
		{[]string{"nonsense"}, exitUsage},
		{[]string{"api", "noSuchOperation"}, exitUsage},
		{[]string{"webhooks", "list", "--bogus"}, exitUsage},
	}
	for _, c := range cases {
		if code, _, errOut := cli(t, c.args...); code != c.want {
			t.Errorf("%v: exit %d, want %d (%s)", c.args, code, c.want, errOut)
		}
	}
	t.Setenv("SILO_TOKEN", "wrong")
	if code, _, errOut := cli(t, "api", "listWidgets"); code != exitUnauthenticated || !strings.Contains(errOut, "auth.session_invalid") {
		t.Errorf("a refused token is exit 3 with Silo's code: %d %s", code, errOut)
	}
	t.Setenv("SILO_TOKEN", "")
	if code, _, errOut := cli(t, "webhooks"); code != exitUnauthenticated || !strings.Contains(errOut, "silo login") {
		t.Errorf("nobody signed in is exit 3, saying how to sign in: %d %s", code, errOut)
	}
}

func TestTablesForPeopleJSONForScripts(t *testing.T) {
	withStandIn(t)
	code, out, errOut := cli(t, "webhooks")
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 2 || !strings.HasPrefix(lines[0], "ID") || !strings.Contains(lines[0], "ENDPOINT URL") || !strings.Contains(lines[0], "LAST DELIVERY STATUS") {
		t.Fatalf("a table with the command's columns: %q", out)
	}
	if !strings.Contains(lines[1], "Plant feed") || !strings.Contains(lines[1], "delivered") {
		t.Fatalf("a row with nested columns read: %q", lines[1])
	}
	_, out, _ = cli(t, "webhooks", "list", "--output", "json")
	var parsed map[string]any
	if err := json.Unmarshal([]byte(out), &parsed); err != nil || parsed["webhooks"] == nil {
		t.Fatalf("JSON as sent: %v %s", err, out)
	}
}

func TestPaginateFollowsToTheLastPage(t *testing.T) {
	withStandIn(t)
	code, out, errOut := cli(t, "api", "listWidgets", "--paginate", "-o", "json")
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	var pages []map[string]any
	if err := json.Unmarshal([]byte(out), &pages); err != nil || len(pages) != 3 {
		t.Fatalf("three pages: %v %s", err, out)
	}
	_, out, _ = cli(t, "api", "listWidgets", "--paginate")
	for _, name := range []string{"Pump", "Valve", "Gauge"} {
		if !strings.Contains(out, name) {
			t.Fatalf("every page's rows in one table: %s", out)
		}
	}
	if code, _, _ := cli(t, "api", "getWidget", "-f", "widgetId=w1", "--paginate"); code != exitUsage {
		t.Fatalf("a route that does not page: %d", code)
	}
}

func TestTheSpecificationIsKeptByItsETag(t *testing.T) {
	s := withStandIn(t)
	cli(t, "api", "--list")
	cli(t, "api", "--list", "widget")
	var asked []string
	for _, r := range s.seen {
		if r.path == "/api/v1/openapi.json" {
			asked = append(asked, r.etag)
		}
	}
	if len(asked) != 2 || asked[0] != "" || asked[1] != `"v1"` {
		t.Fatalf("asked whether it changed the second time: %q", asked)
	}
	_, out, _ := cli(t, "api", "--list", "widget")
	if !strings.Contains(out, "createWidget") || strings.Contains(out, "listWebhooks") {
		t.Fatalf("listed by word: %s", out)
	}
	_, out, _ = cli(t, "api", "--describe", "listWidgets")
	if !strings.Contains(out, "query: limit, cursor") || !strings.Contains(out, "--paginate") {
		t.Fatalf("described: %s", out)
	}
}

func TestOrganisationsListedAndChosen(t *testing.T) {
	dir := t.TempDir()
	t.Setenv("SILO_CONFIG_DIR", dir)
	t.Setenv("SILO_URL", "")
	t.Setenv("SILO_TOKEN", "")
	c := &config{Profiles: map[string]*profile{}, path: filepath.Join(dir, "cli.json")}
	for _, p := range []*profile{
		{URL: "https://silo.example", OrganisationID: "o1", OrganisationName: "Acme", OrganisationSlug: "acme", Person: "Ada", RefreshToken: "r1"},
		{URL: "https://silo.example", OrganisationID: "o2", OrganisationName: "Beta Works", OrganisationSlug: "beta", Person: "Ada", RefreshToken: "r2"},
	} {
		c.Profiles[p.key()] = p
	}
	c.Current = "https://silo.example#o1"
	if err := c.save(); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(filepath.Join(dir, "cli.json"))
	if err != nil || info.Mode().Perm() != 0o600 {
		t.Fatalf("kept readable by its owner only: %v %v", err, info.Mode())
	}
	_, out, _ := cli(t, "orgs")
	if !strings.Contains(out, "*  Acme") || !strings.Contains(out, "Beta Works") {
		t.Fatalf("both, the one in use marked: %q", out)
	}
	if code, out, _ := cli(t, "use", "beta"); code != exitOK || !strings.Contains(out, "Using Beta Works") {
		t.Fatalf("chosen by short name: %d %s", code, out)
	}
	_, out, _ = cli(t, "orgs", "-o", "json")
	if !strings.Contains(out, `"organisationSlug": "beta"`) || strings.Contains(out, "r2") {
		t.Fatalf("JSON, never the tokens: %s", out)
	}
	var listed []map[string]any
	_ = json.Unmarshal([]byte(out), &listed)
	for _, o := range listed {
		if (o["organisationSlug"] == "beta") != (o["current"] == true) {
			t.Fatalf("beta is now current: %s", out)
		}
	}
	if code, _, _ := cli(t, "use", "gamma"); code != exitUnauthenticated {
		t.Fatalf("not signed in to gamma: %d", code)
	}
}

func TestTypedFields(t *testing.T) {
	file := filepath.Join(t.TempDir(), "plan.json")
	_ = os.WriteFile(file, []byte(`{"nodes":[]}`), 0o600)
	cases := map[string]any{"true": true, "false": false, "null": nil, "12": json.Number("12"), "1.5": json.Number("1.5"), "word": "word", `{"a":1}`: map[string]any{"a": json.Number("1")}, "@" + file: map[string]any{"nodes": []any{}}}
	for in, want := range cases {
		got, err := typedValue(in)
		if err != nil || fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%q: %#v (%v), want %#v", in, got, err, want)
		}
	}
}

func TestDataSiloSQLWaitsForItsRows(t *testing.T) {
	s := withStandIn(t)
	code, out, errOut := cli(t, "datasilo", "sql", "select region, count(*) n from suppliers group by region", "-f", "databaseId=d1")
	if code != exitOK {
		t.Fatalf("exit %d: %s", code, errOut)
	}
	sent := s.seen[0]
	for _, r := range s.seen {
		if r.method == "POST" {
			sent = r
		}
	}
	if sent.body["sql"] == nil || sent.body["databaseId"] != "d1" || len(sent.key) < 16 {
		t.Fatalf("the statement sent, with its database and a key: %+v", sent)
	}
	lines := strings.Split(strings.TrimSpace(out), "\n")
	if len(lines) != 4 || !strings.HasPrefix(lines[0], "region") || !strings.Contains(lines[1], "north") || !strings.Contains(lines[2], "-") || !strings.Contains(lines[3], "first 2 rows") {
		t.Fatalf("waited until it finished, then its rows under its columns: %q", out)
	}
}
