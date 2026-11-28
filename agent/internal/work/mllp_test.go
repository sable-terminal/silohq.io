package work

import (
	"bufio"
	"context"
	"crypto/ed25519"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"net"
	"strings"
	"sync"
	"testing"
	"time"

	"silohq.io/agent/internal/grant"
	"silohq.io/agent/internal/hl7"
	"silohq.io/agent/internal/login"
	"silohq.io/agent/internal/protocol"
)

// signFor makes a grant as the cell's actions does: the statements' count and hash.
func (s *httpSigner) signFor(statements []byte, count int) *grant.Signed {
	s.n++
	sum := sha256.Sum256(statements)
	now := time.Now().UTC()
	g := grant.Grant{Version: 1, GrantID: "01a1e000-0000-7000-8000-0000000002" + hex.EncodeToString([]byte{byte(s.n)}), OrganisationID: httpOrg,
		ActionID: "01a1e000-0000-7000-8000-00000000000c", ActionKind: "mutation", ConnectionID: httpConnection, Object: "booking", Statements: count,
		PayloadSHA256: hex.EncodeToString(sum[:]), IssuedAt: now, ExpiresAt: now.Add(5 * time.Minute)}
	text, _ := json.Marshal(g)
	signature := ed25519.Sign(s.key, append([]byte(grant.Prefix+"\x00"), text...))
	return &grant.Signed{Grant: string(text), KeyID: s.keyID, Signature: base64.RawURLEncoding.EncodeToString(signature)}
}

// receiver is a theatre system's MLLP receiver: it answers each message by what its PID says,
// dropping the connection unanswered the first time it sees DROP.
type receiver struct {
	mu       sync.Mutex
	received []string
	dropped  bool
}

func (rv *receiver) serve(t *testing.T) string {
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	go func() {
		for {
			conn, err := ln.Accept()
			if err != nil {
				return
			}
			go func() {
				defer conn.Close()
				r := bufio.NewReader(conn)
				for {
					msg, err := hl7.ReadFrame(r, 1<<20)
					if err != nil {
						return
					}
					h, _ := hl7.ParseHeader(msg)
					rv.mu.Lock()
					rv.received = append(rv.received, h.ControlID())
					drop := strings.Contains(string(msg), "DROP") && !rv.dropped
					if drop {
						rv.dropped = true
					}
					rv.mu.Unlock()
					if drop {
						return
					}
					code, text := "AA", ""
					if strings.Contains(string(msg), "REJECT") {
						code, text = "AE", "Unknown patient"
					}
					ack := h.Ack(code, "R"+h.ControlID(), time.Now(), text)
					if code == "AE" {
						ack = append(ack, []byte("ERR|||204^Unknown key identifier^HL70357\r")...)
					}
					_ = hl7.WriteFrame(conn, ack)
				}
			}()
		}
	}()
	return ln.Addr().String()
}

func message(control, pid string) string {
	return "MSH|^~\\&|SILO|RXH|THEATRES|RXH|20261127093000+0000||SIU^S12^SIU_S12|" + control + "|P|2.5.1\rSCH|APPT-1\rPID|||" + pid + "\r"
}

func runMLLP(t *testing.T, m *MLLP, w map[string]any) []map[string]any {
	t.Helper()
	payload, _ := json.Marshal(w)
	var frames []map[string]any
	if err := m.Send(context.Background(), payload, func(frame any) error {
		raw, _ := json.Marshal(frame)
		var f map[string]any
		_ = json.Unmarshal(raw, &f)
		frames = append(frames, f)
		return nil
	}); err != nil {
		t.Fatal(err)
	}
	return frames
}

func rowsOf(frames []map[string]any) map[string]string {
	out := map[string]string{}
	for _, f := range frames {
		rows, _ := f["rows"].([]any)
		for _, r := range rows {
			row := r.(map[string]any)
			reason, _ := row["reason"].(string)
			out[row["key"].(string)] = row["outcome"].(string) + "/" + reason
		}
	}
	return out
}

func TestHL7MessagesAreSentOnTheirGrantToAllowedReceiversInOrder(t *testing.T) {
	rv := &receiver{}
	addr := rv.serve(t)
	signer := newHTTPSigner(t)
	verifier, err := grant.NewVerifier(signer.pem, httpOrg)
	if err != nil {
		t.Fatal(err)
	}
	targets, _ := login.ParseTargets([]string{"127.0.0.1"})
	m := NewMLLP(verifier, targets)
	m.AckWithin = 2 * time.Second
	statements := func(list ...[3]string) json.RawMessage {
		out := make([]map[string]string, 0, len(list))
		for _, s := range list {
			out = append(out, map[string]string{"key": s[0], "controlId": s[1], "message": message(s[1], s[2])})
		}
		raw, _ := json.Marshal(out)
		return raw
	}
	work := func(raw json.RawMessage, count int, endpoint string) map[string]any {
		return map[string]any{"connectionId": httpConnection, "endpoint": endpoint, "statements": raw, "grant": signer.signFor(raw, count)}
	}

	// Each acknowledged in turn; a broken connection resends the same message, which is then acknowledged.
	raw := statements([3]string{"k1", "C1", "9434765919"}, [3]string{"k2", "C2", "DROP"}, [3]string{"k3", "C3", "9434765920"})
	got := rowsOf(runMLLP(t, m, work(raw, 3, "mllp://"+addr)))
	if got["k1"] != "applied/AA" || got["k2"] != "applied/AA" || got["k3"] != "applied/AA" {
		t.Fatalf("results %v", got)
	}
	rv.mu.Lock()
	if strings.Join(rv.received, ",") != "C1,C2,C2,C3" {
		t.Fatalf("the receiver saw %v: the broken message is sent again with its control id", rv.received)
	}
	rv.received = nil
	rv.mu.Unlock()

	// A rejection is the outcome, with its code and no text, and nothing after it is sent.
	raw = statements([3]string{"k4", "C4", "REJECT"}, [3]string{"k5", "C5", "9434765921"})
	got = rowsOf(runMLLP(t, m, work(raw, 2, "mllp://"+addr)))
	if got["k4"] != "rejected/AE:204" || got["k5"] != "not_attempted/" {
		t.Fatalf("results %v", got)
	}

	// No grant, a grant for other statements, a control id that is not the message's, a host the owner does not allow: nothing sent.
	rv.mu.Lock()
	rv.received = nil
	rv.mu.Unlock()
	raw = statements([3]string{"k6", "C6", "1"})
	unsigned := map[string]any{"connectionId": httpConnection, "endpoint": "mllp://" + addr, "statements": raw}
	if f := runMLLP(t, m, unsigned); f[0]["category"] != protocol.GrantRefused {
		t.Fatalf("unsigned: %v", f)
	}
	other := work(statements([3]string{"k7", "C7", "2"}), 1, "mllp://"+addr)
	other["statements"] = raw
	if f := runMLLP(t, m, other); f[0]["category"] != protocol.GrantRefused || f[0]["reason"] != "payload" {
		t.Fatalf("another grant: %v", f)
	}
	bad, _ := json.Marshal([]map[string]string{{"key": "k8", "controlId": "NOT-IT", "message": message("C8", "1")}})
	if f := runMLLP(t, m, work(bad, 1, "mllp://"+addr)); f[0]["category"] != protocol.Integrity {
		t.Fatalf("control id mismatch: %v", f)
	}
	_, port, _ := net.SplitHostPort(addr)
	if f := runMLLP(t, m, work(raw, 1, "mllp://localhost.example:"+port)); f[0]["category"] != protocol.TargetRefused {
		t.Fatalf("a host not allowed: %v", f)
	}
	rv.mu.Lock()
	defer rv.mu.Unlock()
	if len(rv.received) != 0 {
		t.Fatalf("refused work sent %v", rv.received)
	}
}
