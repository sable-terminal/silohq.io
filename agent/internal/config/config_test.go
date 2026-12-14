package config

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func write(t *testing.T, body string, mode os.FileMode) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "agent.json")
	if err := os.WriteFile(path, []byte(body), mode); err != nil {
		t.Fatal(err)
	}
	return path
}

const good = `{"endpoint":"agent.uk-1.silohq.io:443","stateDir":"/var/lib/silo-agent","name":"plant-a",
  "connections":{"0190f4b2-0000-7000-8000-000000000001":{"dsn":"postgres://ro:secret@db:5432/erp"}}}`

func TestLoadsWithDefaults(t *testing.T) {
	c, err := Load(write(t, good, 0o600))
	if err != nil {
		t.Fatal(err)
	}
	if c.ServerName != "agent.uk-1.silohq.io" || c.HealthListen != "127.0.0.1:9440" || c.MaxConcurrentCalls != 32 || c.MemoryLimitMB != 512 {
		t.Fatalf("defaults: %+v", c)
	}
	dsn, known, err := c.DSN("0190f4b2-0000-7000-8000-000000000001")
	if err != nil || !known || dsn != "postgres://ro:secret@db:5432/erp" {
		t.Fatalf("dsn: %q %v %v", dsn, known, err)
	}
	if _, known, _ := c.DSN("other"); known {
		t.Fatal("a connection the file does not name is known")
	}
}

func TestRefusesAFileOthersMayRead(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("Unix permissions")
	}
	if _, err := Load(write(t, good, 0o644)); err == nil || !strings.Contains(err.Error(), "chmod 600") {
		t.Fatalf("want a refusal naming chmod 600, got %v", err)
	}
}

func TestRefusesWhatTheAgentMustNotDo(t *testing.T) {
	cases := map[string]string{
		"listens beyond loopback": strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","healthListen":"0.0.0.0:9440"`, 1),
		"unknown field":           strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","listen":"0.0.0.0:443"`, 1),
		"no endpoint port":        strings.Replace(good, `agent.uk-1.silohq.io:443`, `agent.uk-1.silohq.io`, 1),
		"too many calls":          strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","maxConcurrentCalls":1000`, 1),
		"a relative file root":    strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","fileRoots":["exports"]`, 1),
		"the whole file system":   strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","fileRoots":["/"]`, 1),
	}
	for name, body := range cases {
		if _, err := Load(write(t, body, 0o600)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// An HL7 v2 feed's listener (D308): the owner names the address and the senders; the cell opens nothing.
func TestAnHL7ListenerIsTheOwnersToConfigure(t *testing.T) {
	const id = "0190f4b2-0000-7000-8000-000000000002"
	feed := func(hl7 string) string {
		return strings.Replace(good, `"connections":{`, `"connections":{"`+id+`":{"hl7":`+hl7+`},`, 1)
	}
	c, err := Load(write(t, feed(`{"listen":"127.0.0.1:2575","senders":["10.1.2.0/24","10.9.9.9"]}`), 0o600))
	if err != nil {
		t.Fatal(err)
	}
	cfg, known, err := c.HL7Listener(id)
	if err != nil || !known || cfg.Address != "127.0.0.1:2575" || len(cfg.Senders) != 2 || cfg.Senders[1].String() != "10.9.9.9/32" || cfg.TLS != nil {
		t.Fatalf("listener: %+v %v %v", cfg, known, err)
	}
	if _, known, _ := c.DSN(id); known {
		t.Fatal("an HL7 connection has no DSN")
	}
	if _, known, _ := c.HL7Listener("0190f4b2-0000-7000-8000-000000000001"); known {
		t.Fatal("a database connection has no listener")
	}
	for name, hl7 := range map[string]string{
		"no senders":             `{"listen":":2575","senders":[]}`,
		"a sender not an IP":     `{"listen":":2575","senders":["pas.example"]}`,
		"no port":                `{"listen":"127.0.0.1","senders":["10.0.0.1"]}`,
		"a host name":            `{"listen":"pas.example:2575","senders":["10.0.0.1"]}`,
		"a key without its cert": `{"listen":":2575","senders":["10.0.0.1"],"tlsKeyFile":"/k.pem"}`,
		"client CAs without TLS": `{"listen":":2575","senders":["10.0.0.1"],"clientCaFile":"/ca.pem"}`,
		"too large a message":    `{"listen":":2575","senders":["10.0.0.1"],"maxMessageKb":9000}`,
	} {
		if _, err := Load(write(t, feed(hl7), 0o600)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}

// Screen scraping (D327) is the owner's to turn on: the browser by its absolute path, a few
// sessions at once, and which connections' reads may post forms.
func TestTheBrowserIsTheOwnersToName(t *testing.T) {
	on := strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","browser":{"executable":"/usr/bin/chromium"}`, 1)
	on = strings.Replace(on, `"dsn":"postgres://ro:secret@db:5432/erp"`, `"dsn":"postgres://ro:secret@db:5432/erp","browserReadsPost":true`, 1)
	c, err := Load(write(t, on, 0o600))
	if err != nil {
		t.Fatal(err)
	}
	if c.Browser == nil || c.Browser.MaxSessions != 2 || c.Browser.NoSandbox || !c.BrowserReadsPost("0190f4b2-0000-7000-8000-000000000001") || c.BrowserReadsPost("other") {
		t.Fatalf("browser: %+v", c.Browser)
	}
	if c, _ := Load(write(t, good, 0o600)); c.Browser != nil {
		t.Fatal("a browser without the owner naming one")
	}
	for name, body := range map[string]string{
		"a relative browser": strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","browser":{"executable":"chromium"}`, 1),
		"too many sessions":  strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","browser":{"executable":"/usr/bin/chromium","maxSessions":9}`, 1),
		"an unknown setting": strings.Replace(good, `"name":"plant-a"`, `"name":"plant-a","browser":{"executable":"/usr/bin/chromium","port":9222}`, 1),
	} {
		if _, err := Load(write(t, body, 0o600)); err == nil {
			t.Errorf("%s: accepted", name)
		}
	}
}
