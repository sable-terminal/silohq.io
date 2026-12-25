// The commands for what people do most (DM8, ENG-729; design 2.10): each verb is an operation of the API with its
// words in order, the list it shows and its columns. Each takes -f and -F for anything else its operation takes, as silo
// api does, so nothing a verb leaves out is out of reach.

package main

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"text/tabwriter"
	"time"
)

type verb struct {
	op      string
	args    []string
	about   string
	list    string
	columns []string
	fixed   map[string]any
	// then follows the answer: "statement" waits for a Data Silo statement and shows its rows.
	then string
}

type noun struct {
	about string
	verbs map[string]verb
	// dflt is the verb a command runs when its first word is not one of them (silo ask "...", silo webhooks).
	dflt string
}

var nouns = map[string]noun{
	"query": {
		about: "an exact answer from a plan in your model's names (a file, or - for stdin)", dflt: "run",
		verbs: map[string]verb{"run": {op: "runNamedPlan", args: []string{"<plan.json>"}, about: "run the plan and show its answer", then: "answer"}},
	},
	"ask": {
		about: "ask a question in words, as Ask does", dflt: "question",
		verbs: map[string]verb{"question": {op: "compileQuestion", args: []string{"question"}, about: "the question, in quotes", fixed: map[string]any{"execute": true}, then: "answer"}},
	},
	"model": {
		about: "your organisation's model: object types, links and metrics", dflt: "types",
		verbs: map[string]verb{
			"types":   {op: "readVocabulary", list: "objectTypes", columns: []string{"apiName", "displayName", "id"}, about: "the object types you may see"},
			"links":   {op: "readVocabulary", list: "linkTypes", columns: []string{"apiName", "forwardName", "fromTypeId", "toTypeId"}, about: "the link types between them"},
			"metrics": {op: "measureOntologyMetrics", list: "measured", about: "each metric, measured now"},
		},
	},
	"connections": {
		about: "the systems connected to Silo", dflt: "list",
		verbs: map[string]verb{
			"list": {op: "listConnections", list: "connections", about: "the connections you may see"},
			"show": {op: "getConnection", args: []string{"connectionId"}, about: "one connection"},
		},
	},
	"apps": {
		about: "apps made in Studio", dflt: "list",
		verbs: map[string]verb{
			"list": {op: "listApps", list: "apps", about: "the apps you may see"},
			"show": {op: "getApp", args: []string{"appId"}, about: "one app"},
		},
	},
	"workflows": {
		about: "work: skills run as work, with their decisions", dflt: "list",
		verbs: map[string]verb{
			"list": {op: "listWorkRuns", list: "runs", about: "work in progress and done"},
			"show": {op: "getWorkRun", args: []string{"runId"}, about: "one piece of work"},
		},
	},
	"pipelines": {
		about: "pipelines, and running them", dflt: "list",
		verbs: map[string]verb{
			"list": {op: "listPipelines", list: "pipelines", about: "the pipelines you may see"},
			"show": {op: "getPipeline", args: []string{"pipelineId"}, about: "one pipeline"},
			"run":  {op: "runPipeline", args: []string{"pipelineId"}, about: "run it now"},
		},
	},
	"crons": {
		about: "Crons: work on a schedule", dflt: "list",
		verbs: map[string]verb{
			"list":   {op: "listCrons", list: "crons", about: "the Crons you may see"},
			"show":   {op: "readCron", args: []string{"cronId"}, about: "one Cron"},
			"delete": {op: "deleteCron", args: []string{"cronId"}, about: "delete it"},
		},
	},
	"datasilo": {
		about: "Data Silo: SQL, databases, tables, loads and exports", dflt: "databases",
		verbs: map[string]verb{
			"databases":  {op: "readDataSilo", list: "databases", about: "the databases you may use"},
			"tables":     {op: "readDataSiloDatabase", args: []string{"databaseId"}, list: "tables", about: "one database's tables"},
			"sql":        {op: "runDataSiloStatement", args: []string{"sql"}, about: "run a statement and show its rows (-f databaseId=… for a database)", then: "statement"},
			"statements": {op: "listDataSiloStatements", list: "statements", about: "statements run"},
			"loads":      {op: "listDataSiloLoads", list: "loads", about: "loads into Data Silo"},
			"exports":    {op: "listDataSiloExports", list: "exports", about: "exports from Data Silo"},
		},
	},
	"jobs": {
		about: "background work you asked for", dflt: "list",
		verbs: map[string]verb{
			"list":   {op: "listMyBackgroundJobs", list: "jobs", columns: []string{"id", "kind", "status", "stage", "queuedAt", "finishedAt"}, about: "your background jobs"},
			"show":   {op: "readBackgroundJob", args: []string{"jobId"}, about: "one job"},
			"cancel": {op: "cancelBackgroundJob", args: []string{"jobId"}, about: "stop it"},
		},
	},
	"webhooks": {
		about: "webhooks: Silo telling your code when something happens", dflt: "list",
		verbs: map[string]verb{
			"list":       {op: "listWebhooks", list: "webhooks", columns: []string{"id", "name", "endpointUrl", "status", "lastDelivery.status", "lastDelivery.at"}, about: "your webhooks"},
			"show":       {op: "getWebhook", args: []string{"webhookId"}, about: "one webhook"},
			"events":     {op: "listWebhookEvents", list: "events", columns: []string{"name", "version", "label"}, about: "the events a webhook may send"},
			"deliveries": {op: "listWebhookEventDeliveries", args: []string{"webhookId"}, list: "deliveries", columns: []string{"id", "eventName", "status", "attempts", "lastStatus", "createdAt"}, about: "what it sent"},
			"test":       {op: "testWebhook", args: []string{"webhookId"}, about: "send it a signed test"},
			"delete":     {op: "deleteWebhook", args: []string{"webhookId"}, about: "delete it"},
		},
	},
	"credentials": {
		about: "your developer credentials (made in Developer › Credentials and tools)", dflt: "list",
		verbs: map[string]verb{
			"list":   {op: "listDeveloperCredentials", list: "credentials", columns: []string{"id", "name", "status", "scopes", "expiresAt", "lastUsedAt"}, about: "your credentials"},
			"revoke": {op: "revokeDeveloperCredential", args: []string{"credentialId"}, about: "stop one at once"},
		},
	},
}

func (a *app) curated(name string, n noun, words []string) error {
	v, chosen := n.verbs[firstWord(words)]
	if chosen {
		words = words[1:]
	} else if v, chosen = n.verbs[n.dflt]; !chosen {
		return usage("silo %s needs one of its commands: silo help %s", name, name)
	}
	p, err := parseArgs(words, map[string]bool{"--field": true, "--raw-field": true, "--idempotency-key": true, "--no-wait": false},
		map[string]string{"-f": "--field", "-F": "--raw-field"})
	if err != nil {
		return err
	}
	if len(p.words) != len(v.args) {
		return usage("silo %s takes %s", strings.TrimSpace(name+" "+verbName(n, v)), strings.Join(append([]string{}, v.args...), " "))
	}
	s, err := a.specFor(a.base())
	if err != nil {
		return err
	}
	o, ok := s.op(v.op)
	if !ok {
		return fmt.Errorf("this Silo has no %s yet: it may be older than this CLI", v.op)
	}
	values := map[string]any{}
	for k, val := range v.fixed {
		values[k] = val
	}
	var body map[string]any
	for i, arg := range v.args {
		word := p.words[i]
		if strings.HasPrefix(arg, "<") {
			// A file (or - for stdin) holding the body's one field: the plan.
			raw, err := a.readInput(word)
			if err != nil {
				return err
			}
			var parsed any
			if err := json.Unmarshal(raw, &parsed); err != nil {
				return usage("%s must be JSON: %v", word, err)
			}
			if m, ok := parsed.(map[string]any); ok && m["plan"] != nil {
				body = m
			} else {
				values["plan"] = parsed
			}
			continue
		}
		values[arg] = word
	}
	for _, f := range p.flags["--field"] {
		k, val, _ := strings.Cut(f, "=")
		values[k] = val
	}
	for _, f := range p.flags["--raw-field"] {
		k, val, _ := strings.Cut(f, "=")
		typed, err := typedValue(val)
		if err != nil {
			return err
		}
		values[k] = typed
	}
	ctx := context.Background()
	raw, err := a.call(ctx, o, values, body, p.value("--idempotency-key"))
	if err != nil {
		return err
	}
	if v.then == "statement" && !p.has("--no-wait") {
		return a.statement(ctx, s, raw)
	}
	if v.then == "answer" {
		return a.answer(raw)
	}
	return a.show(raw, v.list, v.columns)
}

func firstWord(words []string) string {
	if len(words) == 0 {
		return ""
	}
	return words[0]
}

func verbName(n noun, v verb) string {
	for name, candidate := range n.verbs {
		if candidate.op == v.op && strings.Join(candidate.args, " ") == strings.Join(v.args, " ") && candidate.list == v.list {
			if name == n.dflt {
				return ""
			}
			return name
		}
	}
	return ""
}

// statement waits for a Data Silo statement to finish and shows its rows, or why it failed.
func (a *app) statement(ctx context.Context, s *spec, raw []byte) error {
	var started struct {
		ID string `json:"id"`
	}
	if err := json.Unmarshal(raw, &started); err != nil || started.ID == "" {
		return a.show(raw, "", nil)
	}
	read, ok := s.op("readDataSiloStatement")
	if !ok {
		return a.show(raw, "", nil)
	}
	for wait := 200 * time.Millisecond; ; wait = min(wait*2, 5*time.Second) {
		answer, err := a.call(ctx, read, map[string]any{"statementId": started.ID}, nil, "")
		if err != nil {
			return err
		}
		var read struct {
			Statement struct {
				Status         string  `json:"status"`
				Truncated      bool    `json:"truncated"`
				FailureCode    *string `json:"failureCode"`
				FailureMessage *string `json:"failureMessage"`
			} `json:"statement"`
			Result json.RawMessage `json:"result"`
		}
		if err := json.Unmarshal(answer, &read); err != nil {
			return err
		}
		switch read.Statement.Status {
		case "succeeded":
			if a.output == "json" {
				return a.show(answer, "", nil)
			}
			return a.grid(read.Result, read.Statement.Truncated)
		case "failed", "cancelled":
			message := read.Statement.Status
			if read.Statement.FailureMessage != nil {
				message = *read.Statement.FailureMessage
			}
			return fmt.Errorf("the statement %s: %s", read.Statement.Status, message)
		}
		time.Sleep(wait)
	}
}

// grid shows a statement's rows under its columns' names.
func (a *app) grid(raw json.RawMessage, truncated bool) error {
	var result struct {
		Columns []struct {
			Name string `json:"name"`
		} `json:"columns"`
		Rows          [][]any `json:"rows"`
		EngineMessage *string `json:"engineMessage"`
	}
	if len(raw) == 0 || string(raw) == "null" {
		fmt.Fprintln(a.out, "Done.")
		return nil
	}
	if err := json.Unmarshal(raw, &result); err != nil {
		return a.show(raw, "", nil)
	}
	tw := tabwriter.NewWriter(a.out, 0, 4, 2, ' ', 0)
	names := make([]string, len(result.Columns))
	for i, c := range result.Columns {
		names[i] = c.Name
	}
	if len(names) > 0 {
		fmt.Fprintln(tw, strings.Join(names, "\t"))
	}
	for _, row := range result.Rows {
		cells := make([]string, len(row))
		for i, v := range row {
			cells[i] = text(v, 48)
		}
		fmt.Fprintln(tw, strings.Join(cells, "\t"))
	}
	if err := tw.Flush(); err != nil {
		return err
	}
	if truncated {
		fmt.Fprintf(a.out, "(the first %d rows: --output json for the statement, or export it for every row)\n", len(result.Rows))
	}
	if result.EngineMessage != nil && *result.EngineMessage != "" {
		fmt.Fprintln(a.errOut, *result.EngineMessage)
	}
	return nil
}

// answer shows what a plan or a question came back with: its rows as a table, or why Silo did not answer.
func (a *app) answer(raw []byte) error {
	v, err := decodeOrdered(raw)
	if err != nil {
		return a.show(raw, "", nil)
	}
	switch at(v, "outcome") {
	case "refusal":
		reason := text(at(v, "refusal.message"), 300)
		if reason == "-" {
			reason = text(at(v, "refusal"), 300)
		}
		if a.output == "json" {
			_ = a.show(raw, "", nil)
		}
		return fmt.Errorf("Silo did not answer: %s (%s)", reason, text(at(v, "refusal.code"), 80))
	case "clarification":
		if a.output == "json" {
			_ = a.show(raw, "", nil)
		}
		return usage("Silo needs the question narrowed: %s", text(at(v, "clarification"), 400))
	}
	if a.output == "json" {
		return a.show(raw, "", nil)
	}
	for _, list := range []string{"result.page.groups", "result.page.objects"} {
		if rows, ok := at(v, list).([]any); ok && (len(rows) > 0 || list == "result.page.objects") {
			if total := at(v, "result.total"); total != nil && list == "result.page.objects" {
				defer fmt.Fprintf(a.errOut, "%s in all\n", text(total, 20))
			}
			return table(a.out, rows, nil)
		}
	}
	return fields(a.out, v)
}
