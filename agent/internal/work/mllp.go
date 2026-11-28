package work

// HL7 v2 over MLLP (D308): mllp.send sends messages the cell wrote to a hospital system's
// receiver (its interface engine, a theatre or PAS system) on the customer's network.
//
//   - Only on the execution grant actions signed for exactly these statements (package grant),
//     each statement a message as it is sent and its control id (MSH-10), which must be the
//     message's own. A grant runs once.
//   - Only to a host the host's owner allows (configuration `targets`), at the addresses allowed;
//     mllps:// over TLS with this host's trust store (and the customer's CA, `webhookCaFile`).
//   - In order, one at a time, each waiting for its acknowledgement: AA or CA is applied; AE, AR,
//     CE or CR is the receiver's rejection, the outcome, with its error code (HL7 table 0357,
//     never its text), and nothing after it is sent. A connection that breaks before the answer
//     is opened again once and the same message sent again with the same control id, by which a
//     receiver knows a repeat; no answer then is unknown (it may have been taken), and nothing
//     after it is sent.

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/json"
	"errors"
	"net"
	"net/netip"
	"net/url"
	"strconv"
	"time"

	"silohq.io/agent/internal/grant"
	"silohq.io/agent/internal/hl7"
	"silohq.io/agent/internal/login"
	"silohq.io/agent/internal/protocol"
)

const (
	maxMLLPStatements = 1_000
	defaultMLLPPort   = "2575"
	mllpAckWithin     = 30 * time.Second
)

type mllpWork struct {
	ConnectionID string          `json:"connectionId"`
	Endpoint     string          `json:"endpoint"`
	Statements   json.RawMessage `json:"statements"`
	Grant        *grant.Signed   `json:"grant"`
}

type mllpStatement struct {
	Key       string `json:"key"`
	ControlID string `json:"controlId"`
	Message   string `json:"message"`
}

// MLLP sends HL7 v2 messages for the cell.
type MLLP struct {
	grants  *grant.Verifier
	targets login.Targets
	// Resolve finds a host's addresses; nil uses the system resolver (tests replace it).
	Resolve func(context.Context, string) ([]netip.Addr, error)
	// Roots are the certificate authorities trusted for mllps://; nil is the system's.
	Roots *x509.CertPool
	// AckWithin bounds the wait for each acknowledgement; 0 is 30 seconds.
	AckWithin time.Duration
}

func NewMLLP(grants *grant.Verifier, targets login.Targets) *MLLP {
	return &MLLP{grants: grants, targets: targets}
}

type mllpEndpoint struct {
	host, port string
	tls        bool
}

func parseMLLPEndpoint(raw string) (mllpEndpoint, bool) {
	u, err := url.Parse(raw)
	if err != nil || (u.Scheme != "mllp" && u.Scheme != "mllps") || u.User != nil || u.Hostname() == "" ||
		(u.Path != "" && u.Path != "/") || u.RawQuery != "" || u.Fragment != "" {
		return mllpEndpoint{}, false
	}
	port := u.Port()
	if port == "" {
		port = defaultMLLPPort
	}
	if n, err := strconv.Atoi(port); err != nil || n < 1 || n > 65535 {
		return mllpEndpoint{}, false
	}
	return mllpEndpoint{host: u.Hostname(), port: port, tls: u.Scheme == "mllps"}, true
}

// Send runs mllp.send.
func (m *MLLP) Send(ctx context.Context, payload json.RawMessage, emit Emit) error {
	var w mllpWork
	var statements []mllpStatement
	if json.Unmarshal(payload, &w) != nil || json.Unmarshal(w.Statements, &statements) != nil || len(statements) == 0 || len(statements) > maxMLLPStatements {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	for _, s := range statements {
		h, err := hl7.ParseHeader([]byte(s.Message))
		if err != nil || s.Key == "" || s.ControlID == "" || h.ControlID() != s.ControlID || len(s.Message) > hl7.DefaultMaxMessageBytes {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
	}
	endpoint, ok := parseMLLPEndpoint(w.Endpoint)
	if !ok {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	if m.grants == nil {
		return emit(protocol.Error{Type: "error", Category: protocol.GrantRefused, Reason: "unsigned"})
	}
	if _, reason := m.grants.Check(w.Grant, w.ConnectionID, w.Statements, len(statements)); reason != "" {
		return emit(protocol.Error{Type: "error", Category: protocol.GrantRefused, Reason: reason})
	}
	addrs, allowed := m.targets.Allow(ctx, endpoint.host, m.Resolve)
	if !allowed {
		return emit(protocol.Error{Type: "error", Category: protocol.TargetRefused, Reason: "target"})
	}
	dial := func() (net.Conn, error) {
		dialer := &net.Dialer{Timeout: 10 * time.Second}
		var conn net.Conn
		var err error
		if addrs == nil {
			conn, err = dialer.DialContext(ctx, "tcp", net.JoinHostPort(endpoint.host, endpoint.port))
		} else {
			for _, addr := range addrs {
				if conn, err = dialer.DialContext(ctx, "tcp", net.JoinHostPort(addr, endpoint.port)); err == nil {
					break
				}
			}
		}
		if err != nil {
			return nil, err
		}
		if !endpoint.tls {
			return conn, nil
		}
		t := tls.Client(conn, &tls.Config{ServerName: endpoint.host, RootCAs: m.Roots, MinVersion: tls.VersionTLS12})
		if err := t.HandshakeContext(ctx); err != nil {
			conn.Close()
			return nil, err
		}
		return t, nil
	}
	within := m.AckWithin
	if within <= 0 {
		within = mllpAckWithin
	}
	exchange := func(conn net.Conn, r *bufio.Reader, message string) (hl7.AckReply, error) {
		deadline := time.Now().Add(within)
		if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
			deadline = d
		}
		_ = conn.SetDeadline(deadline)
		if err := hl7.WriteFrame(conn, []byte(message)); err != nil {
			return hl7.AckReply{}, err
		}
		raw, err := hl7.ReadFrame(r, hl7.DefaultMaxMessageBytes)
		if err != nil {
			return hl7.AckReply{}, err
		}
		return hl7.ReadAck(raw)
	}
	conn, err := dial()
	if err != nil {
		if errors.Is(ctx.Err(), context.DeadlineExceeded) {
			return emit(protocol.NewError(protocol.Timeout, ""))
		}
		return emit(protocol.NewError(protocol.SourceUnreachable, ""))
	}
	defer func() {
		if conn != nil {
			conn.Close()
		}
	}()
	r := bufio.NewReader(conn)
	rows := make([]map[string]any, 0, len(statements))
	row := func(key, outcome, reason string) {
		entry := map[string]any{"key": key, "outcome": outcome, "nodes": []any{}}
		if reason != "" {
			entry["reason"] = reason
		}
		rows = append(rows, entry)
	}
	stopped := false
	for _, s := range statements {
		if stopped {
			row(s.Key, "not_attempted", "")
			continue
		}
		reply, err := exchange(conn, r, s.Message)
		if err != nil && ctx.Err() == nil {
			// Broken before the answer: once more, on a new connection, with the same control id.
			conn.Close()
			conn = nil
			if again, derr := dial(); derr == nil {
				conn, r = again, bufio.NewReader(again)
				reply, err = exchange(conn, r, s.Message)
			}
		}
		switch {
		case err != nil:
			row(s.Key, "unknown", "no_acknowledgement")
			stopped = true
		case reply.ControlID != s.ControlID:
			row(s.Key, "unknown", "acknowledgement_mismatch")
			stopped = true
		case reply.Accepted():
			row(s.Key, "applied", reply.Code)
		default:
			reason := reply.Code
			if reply.ErrorCode != "" {
				reason += ":" + reply.ErrorCode
			}
			row(s.Key, "rejected", reason)
			stopped = true
		}
		if conn == nil {
			stopped = true
		}
	}
	if err := emit(protocol.NewRows(rows)); err != nil {
		return err
	}
	return emit(protocol.NewDone(len(rows), false))
}
