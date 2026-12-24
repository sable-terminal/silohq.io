// The API as the Silo the CLI talks to describes it (/api/v1/openapi.json), read at run time and kept by its ETag, so
// `silo api` reaches every operation that Silo has, even ones newer than this binary (DM8, ENG-729).

package main

import (
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// op is one operation of the specification.
type op struct {
	Name        string
	Method      string
	Path        string
	Tag         string
	Scope       string
	Description string
	PathParams  []string
	Query       []string
	Keyed       bool
	SignedIn    bool
	HasBody     bool
	PagingNext  string
	PagingInto  string
	Deprecated  string
}

type spec struct {
	ops map[string]*op
}

func (s *spec) op(name string) (*op, bool) {
	o, ok := s.ops[name]
	return o, ok
}

func (s *spec) names() []string {
	names := make([]string, 0, len(s.ops))
	for n := range s.ops {
		names = append(names, n)
	}
	sort.Strings(names)
	return names
}

var unsafeName = regexp.MustCompile(`[^A-Za-z0-9.-]+`)

// loadSpec reads the Silo's specification, asking only whether it changed when a copy is kept, and using the copy if
// the Silo cannot be reached.
func loadSpec(base string, client *http.Client) (*spec, error) {
	dir, err := configDir()
	if err != nil {
		return nil, err
	}
	file := filepath.Join(dir, "specs", unsafeName.ReplaceAllString(strings.TrimPrefix(strings.TrimPrefix(base, "https://"), "http://"), "_")+".json")
	kept, _ := os.ReadFile(file)
	etag, _ := os.ReadFile(file + ".etag")
	req, err := http.NewRequest(http.MethodGet, strings.TrimRight(base, "/")+"/api/v1/openapi.json", nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Accept", "application/json")
	req.Header.Set("User-Agent", userAgent())
	if len(kept) > 0 && len(etag) > 0 {
		req.Header.Set("If-None-Match", string(etag))
	}
	res, err := client.Do(req)
	switch {
	case err != nil && len(kept) > 0:
		return parseSpec(kept)
	case err != nil:
		return nil, fmt.Errorf("could not reach %s to read its API: %w", base, err)
	}
	defer res.Body.Close()
	if res.StatusCode == http.StatusNotModified && len(kept) > 0 {
		return parseSpec(kept)
	}
	if res.StatusCode != http.StatusOK {
		if len(kept) > 0 {
			return parseSpec(kept)
		}
		return nil, fmt.Errorf("%s answered %d for its API's description", base, res.StatusCode)
	}
	raw, err := io.ReadAll(res.Body)
	if err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Dir(file), 0o700); err == nil {
		_ = os.WriteFile(file, raw, 0o600)
		_ = os.WriteFile(file+".etag", []byte(res.Header.Get("ETag")), 0o600)
	}
	return parseSpec(raw)
}

type jsonObject = map[string]any

func object(v any) jsonObject {
	o, _ := v.(map[string]any)
	return o
}

func parseSpec(raw []byte) (*spec, error) {
	var doc jsonObject
	if err := json.Unmarshal(raw, &doc); err != nil {
		return nil, fmt.Errorf("the API's description could not be read: %w", err)
	}
	schemas := object(object(doc["components"])["schemas"])
	s := &spec{ops: map[string]*op{}}
	for path, item := range object(doc["paths"]) {
		for _, method := range []string{"get", "post", "put", "patch", "delete"} {
			o := object(object(item)[method])
			if o == nil {
				continue
			}
			name, _ := o["operationId"].(string)
			if name == "" {
				continue
			}
			x := &op{Name: name, Method: strings.ToUpper(method), Path: path}
			if tags, ok := o["tags"].([]any); ok && len(tags) > 0 {
				x.Tag, _ = tags[0].(string)
			}
			x.Scope, _ = o["x-silo-scope"].(string)
			x.Description, _ = o["description"].(string)
			security, _ := o["security"].([]any)
			x.SignedIn = len(security) > 0
			_, x.HasBody = o["requestBody"]
			for _, p := range asList(o["parameters"]) {
				param := object(p)
				if ref, _ := param["$ref"].(string); strings.HasSuffix(ref, "/IdempotencyKey") {
					x.Keyed = true
					continue
				}
				n, _ := param["name"].(string)
				switch param["in"] {
				case "path":
					x.PathParams = append(x.PathParams, n)
				case "query":
					x.Query = append(x.Query, n)
				}
			}
			if d := object(o["x-silo-deprecation"]); d != nil {
				x.Deprecated = fmt.Sprintf("deprecated since %v, served until %v", d["since"], d["sunset"])
				if succ, ok := d["successor"].(string); ok {
					x.Deprecated += ": use " + succ
				}
			}
			pagingOf(x, o, schemas)
			s.ops[name] = x
		}
	}
	return s, nil
}

func asList(v any) []any {
	l, _ := v.([]any)
	return l
}

func resolve(schema jsonObject, schemas jsonObject) jsonObject {
	for i := 0; i < 8 && schema != nil; i++ {
		ref, _ := schema["$ref"].(string)
		if ref == "" {
			return schema
		}
		schema = object(schemas[ref[strings.LastIndex(ref, "/")+1:]])
	}
	return schema
}

// pagingOf finds where a route's next page is, as the SDKs do: its answer's next (or nextCursor) is either an object of
// the query that asks for the next page, or a value for the first of cursor, after, from, offset or page it takes.
func pagingOf(x *op, o jsonObject, schemas jsonObject) {
	if x.Method != http.MethodGet {
		return
	}
	answer := resolve(object(object(object(object(object(o["responses"])["200"])["content"])["application/json"])["schema"]), schemas)
	properties := object(answer["properties"])
	field := ""
	for _, name := range []string{"next", "nextCursor"} {
		if properties[name] != nil {
			field = name
			break
		}
	}
	if field == "" {
		return
	}
	query := map[string]bool{}
	for _, q := range x.Query {
		query[q] = true
	}
	next := resolve(object(properties[field]), schemas)
	for _, choice := range append(asList(next["anyOf"]), asList(next["oneOf"])...) {
		if c := resolve(object(choice), schemas); c["type"] == "object" {
			next = c
		}
	}
	if next["type"] == "object" {
		for name := range object(next["properties"]) {
			if !query[name] {
				return
			}
		}
		x.PagingNext, x.PagingInto = field, "query"
		return
	}
	for _, p := range []string{"cursor", "after", "from", "offset", "page"} {
		if query[p] {
			x.PagingNext, x.PagingInto = field, p
			return
		}
	}
}

var errNoSpec = signInNeeded{"not signed in: run silo login <your Silo's address>, or set SILO_URL"}

// specFor reads the specification of the Silo the CLI is talking to, once per run.
func (a *app) specFor(base string) (*spec, error) {
	if a.spec != nil {
		return a.spec, nil
	}
	if base == "" {
		return nil, errNoSpec
	}
	s, err := loadSpec(base, &http.Client{Timeout: 30 * time.Second})
	if err != nil {
		return nil, err
	}
	a.spec = s
	return s, nil
}
