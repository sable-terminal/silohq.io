// silo api (DM8, ENG-729): any operation the Silo describes, by its name. Fields name its path parameters, its query or
// its body, whichever it takes: -f key=value is text, -F key=value is typed (true, false, null, numbers, JSON, @file).
// A dotted key reaches into the body (-f filter.risk=high). --input sends a JSON body from a file or stdin, the fields
// set over it. --paginate follows a route that pages to its last page.

package main

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"os"
	"strings"
	"text/tabwriter"
)

func (a *app) api(args []string) error {
	p, err := parseArgs(args, map[string]bool{
		"--field": true, "--raw-field": true, "--input": true, "--paginate": false, "--list": false, "--describe": false, "--idempotency-key": true,
	}, map[string]string{"-f": "--field", "-F": "--raw-field", "-i": "--input"})
	if err != nil {
		return err
	}
	s, err := a.specFor(a.base())
	if err != nil {
		return err
	}
	if p.has("--list") {
		return a.listOperations(s, p.words)
	}
	if len(p.words) != 1 {
		return usage("silo api <operation>: silo api --list shows them")
	}
	o, ok := s.op(p.words[0])
	if !ok {
		return usage("this Silo has no operation %q: silo api --list %s", p.words[0], p.words[0])
	}
	if p.has("--describe") {
		return a.describe(o)
	}
	values := map[string]any{}
	for _, f := range p.flags["--field"] {
		k, v, found := strings.Cut(f, "=")
		if !found {
			return usage("-f takes key=value, not %q", f)
		}
		values[k] = v
	}
	for _, f := range p.flags["--raw-field"] {
		k, v, found := strings.Cut(f, "=")
		if !found {
			return usage("-F takes key=value, not %q", f)
		}
		typed, err := typedValue(v)
		if err != nil {
			return err
		}
		values[k] = typed
	}
	var body map[string]any
	if in := p.value("--input"); in != "" {
		raw, err := a.readInput(in)
		if err != nil {
			return err
		}
		if err := json.Unmarshal(raw, &body); err != nil {
			return usage("--input must be a JSON object: %v", err)
		}
	}
	if o.Deprecated != "" {
		fmt.Fprintf(a.errOut, "silo: %s is %s\n", o.Name, o.Deprecated)
	}
	ctx := context.Background()
	if p.has("--paginate") {
		if o.PagingNext == "" {
			return usage("%s does not page", o.Name)
		}
		return a.paginate(ctx, o, values)
	}
	raw, err := a.call(ctx, o, values, body, p.value("--idempotency-key"))
	if err != nil {
		return err
	}
	return a.show(raw, "", nil)
}

// typedValue reads -F's value: true, false, null, a number, JSON, or @file (its JSON, or its text).
func typedValue(v string) (any, error) {
	switch v {
	case "true":
		return true, nil
	case "false":
		return false, nil
	case "null":
		return nil, nil
	}
	if strings.HasPrefix(v, "@") {
		raw, err := os.ReadFile(v[1:])
		if err != nil {
			return nil, err
		}
		var parsed any
		if json.Unmarshal(raw, &parsed) == nil {
			return parsed, nil
		}
		return string(raw), nil
	}
	var parsed any
	d := json.NewDecoder(strings.NewReader(v))
	d.UseNumber()
	if err := d.Decode(&parsed); err == nil && !d.More() {
		return parsed, nil
	}
	return v, nil
}

func (a *app) readInput(name string) ([]byte, error) {
	if name == "-" {
		return io.ReadAll(a.in)
	}
	return os.ReadFile(name)
}

// paginate prints each page: as JSON, a list of the pages; as a table, every page's rows together.
func (a *app) paginate(ctx context.Context, o *op, values map[string]any) error {
	c, err := a.client()
	if err != nil {
		return err
	}
	path, query, _, err := split(o, values, nil)
	if err != nil {
		return err
	}
	var pages [][]byte
	for page, err := range c.CallPages(ctx, route(o), o.PagingNext, o.PagingInto, path, query) {
		if err != nil {
			return err
		}
		pages = append(pages, page)
	}
	if a.output == "json" {
		joined := append([]byte("["), bytes.Join(pages, []byte(","))...)
		return a.show(append(joined, ']'), "", nil)
	}
	var rows []any
	var columns []string
	for _, raw := range pages {
		v, err := decodeOrdered(raw)
		if err != nil {
			return err
		}
		if r, ok := rowsOf(v, ""); ok {
			rows = append(rows, r...)
		}
	}
	return table(a.out, rows, columns)
}

func (a *app) listOperations(s *spec, words []string) error {
	tw := tabwriter.NewWriter(a.out, 0, 4, 2, ' ', 0)
	if a.output != "json" {
		fmt.Fprintln(tw, "OPERATION\tMETHOD\tPATH\tSCOPE")
	}
	var list []map[string]any
	for _, name := range s.names() {
		o, _ := s.op(name)
		match := true
		for _, w := range words {
			w = strings.ToLower(w)
			if !strings.Contains(strings.ToLower(o.Name), w) && !strings.Contains(strings.ToLower(o.Path), w) {
				match = false
			}
		}
		if !match {
			continue
		}
		if a.output == "json" {
			list = append(list, map[string]any{"operation": o.Name, "method": o.Method, "path": o.Path, "scope": o.Scope, "pages": o.PagingNext != ""})
			continue
		}
		fmt.Fprintf(tw, "%s\t%s\t%s\t%s\n", o.Name, o.Method, o.Path, o.Scope)
	}
	if a.output == "json" {
		raw, _ := json.MarshalIndent(list, "", "  ")
		_, err := fmt.Fprintln(a.out, string(raw))
		return err
	}
	return tw.Flush()
}

func (a *app) describe(o *op) error {
	fmt.Fprintf(a.out, "%s\n  %s %s\n", o.Name, o.Method, o.Path)
	for _, line := range strings.Split(o.Description, "\n\n") {
		if strings.TrimSpace(line) != "" {
			fmt.Fprintf(a.out, "  %s\n", strings.Join(strings.Fields(line), " "))
		}
	}
	if len(o.PathParams) > 0 {
		fmt.Fprintf(a.out, "  path: %s\n", strings.Join(o.PathParams, ", "))
	}
	if len(o.Query) > 0 {
		fmt.Fprintf(a.out, "  query: %s\n", strings.Join(o.Query, ", "))
	}
	if o.HasBody {
		fmt.Fprintln(a.out, "  takes a JSON body: -f, -F or --input")
	}
	if o.PagingNext != "" {
		fmt.Fprintln(a.out, "  pages: --paginate follows it to the last page")
	}
	return nil
}
