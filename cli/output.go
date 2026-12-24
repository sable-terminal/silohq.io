// What the CLI prints (DM8, ENG-729): an answer as JSON (--output json, exactly as Silo sent it, indented), or for
// people a table of the list it holds, or its fields one to a line. Fields keep the order Silo sent them in.

package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"strings"
	"text/tabwriter"
	"unicode/utf8"
)

// ordered is a JSON object that keeps its keys' order.
type ordered struct {
	keys   []string
	values map[string]any
}

func (o *ordered) get(key string) (any, bool) {
	v, ok := o.values[key]
	return v, ok
}

// decodeOrdered reads JSON with each object as *ordered, numbers as json.Number.
func decodeOrdered(raw []byte) (any, error) {
	d := json.NewDecoder(bytes.NewReader(raw))
	d.UseNumber()
	return readValue(d)
}

func readValue(d *json.Decoder) (any, error) {
	t, err := d.Token()
	if err != nil {
		return nil, err
	}
	switch v := t.(type) {
	case json.Delim:
		switch v {
		case '{':
			o := &ordered{values: map[string]any{}}
			for d.More() {
				k, err := d.Token()
				if err != nil {
					return nil, err
				}
				key, _ := k.(string)
				value, err := readValue(d)
				if err != nil {
					return nil, err
				}
				if _, seen := o.values[key]; !seen {
					o.keys = append(o.keys, key)
				}
				o.values[key] = value
			}
			_, err := d.Token()
			return o, err
		case '[':
			list := []any{}
			for d.More() {
				value, err := readValue(d)
				if err != nil {
					return nil, err
				}
				list = append(list, value)
			}
			_, err := d.Token()
			return list, err
		}
	}
	return t, nil
}

func scalar(v any) bool {
	switch v.(type) {
	case nil, string, bool, json.Number:
		return true
	}
	return false
}

func cut(s string, n int) string {
	s = strings.ReplaceAll(strings.ReplaceAll(s, "\n", " "), "\t", " ")
	if utf8.RuneCountInString(s) <= n {
		return s
	}
	return string([]rune(s)[:n-1]) + "…"
}

// text is a value as a cell shows it.
func text(v any, width int) string {
	switch x := v.(type) {
	case nil:
		return "-"
	case string:
		return cut(x, width)
	case bool:
		if x {
			return "yes"
		}
		return "no"
	case json.Number:
		return x.String()
	case []any:
		if len(x) == 0 {
			return "-"
		}
		if all := func() bool {
			for _, i := range x {
				if !scalar(i) {
					return false
				}
			}
			return true
		}(); all {
			parts := make([]string, len(x))
			for i, item := range x {
				parts[i] = text(item, width)
			}
			return cut(strings.Join(parts, ", "), width)
		}
		return fmt.Sprintf("%d items", len(x))
	case *ordered:
		raw, _ := json.Marshal(plain(x))
		return cut(string(raw), width)
	}
	return cut(fmt.Sprint(v), width)
}

// plain is an ordered value as maps and slices, for marshalling.
func plain(v any) any {
	switch x := v.(type) {
	case *ordered:
		m := make(map[string]any, len(x.keys))
		for _, k := range x.keys {
			m[k] = plain(x.values[k])
		}
		return m
	case []any:
		out := make([]any, len(x))
		for i, item := range x {
			out[i] = plain(item)
		}
		return out
	}
	return v
}

// at is the value at a dotted path (lastDelivery.status).
func at(v any, path string) any {
	for _, part := range strings.Split(path, ".") {
		o, ok := v.(*ordered)
		if !ok {
			return nil
		}
		v = o.values[part]
	}
	return v
}

// rowsOf is the list an answer holds: the field named, or its one list of objects, or the answer if it is a list.
func rowsOf(v any, list string) ([]any, bool) {
	if l, ok := v.([]any); ok {
		return l, true
	}
	o, ok := v.(*ordered)
	if !ok {
		return nil, false
	}
	if list != "" {
		l, ok := o.values[list].([]any)
		return l, ok
	}
	var found []any
	count := 0
	for _, k := range o.keys {
		if l, ok := o.values[k].([]any); ok && (len(l) == 0 || !scalar(l[0])) {
			found = l
			count++
		}
	}
	return found, count == 1
}

// show prints an answer: JSON, or a table of its list, or its fields.
func (a *app) show(raw []byte, list string, columns []string) error {
	if len(bytes.TrimSpace(raw)) == 0 {
		if a.output != "json" {
			fmt.Fprintln(a.out, "Done.")
		}
		return nil
	}
	if a.output == "json" {
		var pretty bytes.Buffer
		if err := json.Indent(&pretty, raw, "", "  "); err != nil {
			_, err = a.out.Write(raw)
			return err
		}
		pretty.WriteByte('\n')
		_, err := pretty.WriteTo(a.out)
		return err
	}
	v, err := decodeOrdered(raw)
	if err != nil {
		_, err = a.out.Write(raw)
		return err
	}
	if rows, ok := rowsOf(v, list); ok {
		return table(a.out, rows, columns)
	}
	return fields(a.out, v)
}

func table(w io.Writer, rows []any, columns []string) error {
	if len(rows) == 0 {
		_, err := fmt.Fprintln(w, "None.")
		return err
	}
	if len(columns) == 0 {
		columns = columnsOf(rows[0])
	}
	tw := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	header := make([]string, len(columns))
	for i, c := range columns {
		header[i] = strings.ToUpper(strings.Join(splitWords(strings.ReplaceAll(c, ".", " ")), " "))
	}
	fmt.Fprintln(tw, strings.Join(header, "\t"))
	for _, row := range rows {
		cells := make([]string, len(columns))
		for i, c := range columns {
			cells[i] = text(at(row, c), 48)
		}
		if len(columns) == 0 {
			cells = []string{text(row, 96)}
		}
		fmt.Fprintln(tw, strings.Join(cells, "\t"))
	}
	return tw.Flush()
}

// columnsOf is a row's fields to show: its own, and those one level inside it (measures.n), up to eight.
func columnsOf(row any) []string {
	first, ok := row.(*ordered)
	if !ok {
		return nil
	}
	var columns []string
	for _, k := range first.keys {
		switch v := first.values[k].(type) {
		case *ordered:
			for _, inner := range v.keys {
				if scalar(v.values[inner]) {
					columns = append(columns, k+"."+inner)
				}
			}
		default:
			if scalar(v) {
				columns = append(columns, k)
			}
		}
	}
	if len(columns) > 8 {
		columns = columns[:8]
	}
	return columns
}

func fields(w io.Writer, v any) error {
	o, ok := v.(*ordered)
	if !ok {
		_, err := fmt.Fprintln(w, text(v, 400))
		return err
	}
	tw := tabwriter.NewWriter(w, 0, 4, 2, ' ', 0)
	for _, k := range o.keys {
		fmt.Fprintf(tw, "%s\t%s\n", strings.Join(splitWords(k), " "), text(o.values[k], 96))
	}
	return tw.Flush()
}

// splitWords is a camelCase name in words: endpointUrl is endpoint url.
func splitWords(name string) []string {
	var words []string
	start := 0
	for i := 1; i < len(name); i++ {
		if name[i] >= 'A' && name[i] <= 'Z' && name[i-1] >= 'a' && name[i-1] <= 'z' {
			words = append(words, strings.ToLower(name[start:i]))
			start = i
		}
	}
	return append(words, strings.ToLower(name[start:]))
}
