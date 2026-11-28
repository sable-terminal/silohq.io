package hl7

import (
	"bufio"
	"bytes"
	"context"
	"errors"
	"net"
	"net/netip"
	"strings"
	"sync"
	"testing"
	"time"
)

const adt = "MSH|^~\\&|PAS|RXH|SILO|RXH|20261127090000||ADT^A08^ADT_A01|MSG00001|P|2.5.1\rPID|1||9434765919^^^NHS^NH||SMITH^JOHN\r"

func TestFrames(t *testing.T) {
	var buf bytes.Buffer
	buf.WriteString("noise")
	if err := WriteFrame(&buf, []byte("MSH|^~\\&|A")); err != nil {
		t.Fatal(err)
	}
	// A file separator inside a message is kept.
	if err := WriteFrame(&buf, []byte("MSH|^~\\&|B\x1cX")); err != nil {
		t.Fatal(err)
	}
	if err := WriteFrame(&buf, bytes.Repeat([]byte("x"), 50)); err != nil {
		t.Fatal(err)
	}
	r := bufio.NewReader(&buf)
	for _, want := range []string{"MSH|^~\\&|A", "MSH|^~\\&|B\x1cX"} {
		got, err := ReadFrame(r, 40)
		if err != nil || string(got) != want {
			t.Fatalf("frame %q, %v; want %q", got, err, want)
		}
	}
	got, err := ReadFrame(r, 40)
	if !errors.Is(err, ErrTooLarge) || len(got) != 40 {
		t.Fatalf("a long frame: %d bytes, %v", len(got), err)
	}
}

func TestHeaderAndAck(t *testing.T) {
	h, err := ParseHeader([]byte(adt))
	if err != nil {
		t.Fatal(err)
	}
	if h.ControlID() != "MSG00001" || h.MessageType() != "ADT^A08" || h.Get(3) != "PAS" || h.Get(12) != "2.5.1" {
		t.Fatalf("header read wrong: %q %q %q", h.ControlID(), h.MessageType(), h.Get(3))
	}
	if enhanced, _ := h.Enhanced(); enhanced {
		t.Fatal("original mode read as enhanced")
	}
	at := time.Date(2026, 11, 27, 9, 30, 0, 0, time.UTC)
	ack := h.Ack("AE", "ACK1", at, "Unknown|patient")
	want := "MSH|^~\\&|SILO|RXH|PAS|RXH|20261127093000+0000||ACK^A08^ACK|ACK1|P|2.5.1\rMSA|AE|MSG00001|Unknown\\F\\patient\r"
	if string(ack) != want {
		t.Fatalf("ack\n%q\nwant\n%q", ack, want)
	}
	reply, err := ReadAck(ack)
	if err != nil || reply.Code != "AE" || reply.ControlID != "MSG00001" || reply.Accepted() {
		t.Fatalf("ack read wrong: %+v %v", reply, err)
	}
	// Another message's own encoding characters, and an error code from ERR.
	other := []byte("MSH#*~\\%#APP#FAC#SILO#X#20261127##ACK#C1#P#2.4\rMSA#AR#M9\rERR###207*Application internal error\r")
	reply, err = ReadAck(other)
	if err != nil || reply.Code != "AR" || reply.ControlID != "M9" || reply.ErrorCode != "207" {
		t.Fatalf("other encoding read wrong: %+v %v", reply, err)
	}
	if _, err := ReadAck([]byte(adt)); !errors.Is(err, ErrNotAck) {
		t.Fatalf("a message read as an ack: %v", err)
	}
	if _, err := ParseHeader([]byte("PID|1")); !errors.Is(err, ErrNoHeader) {
		t.Fatalf("no header: %v", err)
	}
}

type memoryStore struct {
	mu       sync.Mutex
	messages []string
	full     bool
}

func (s *memoryStore) store(msg []byte, _ time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.full {
		return ErrFull
	}
	s.messages = append(s.messages, string(msg))
	return nil
}

func listen(t *testing.T, senders []netip.Prefix, store *memoryStore) string {
	t.Helper()
	probe, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := probe.Addr().String()
	probe.Close()
	ctx, cancel := context.WithCancel(context.Background())
	started := make(chan struct{})
	done := make(chan error, 1)
	l := &Listener{Config: ListenConfig{Address: addr, Senders: senders, MaxMessageBytes: 4096}, Store: store.store,
		Started: func() error { close(started); return nil }}
	go func() { done <- l.Run(ctx) }()
	select {
	case <-started:
	case err := <-done:
		t.Fatalf("the listener did not start: %v", err)
	}
	t.Cleanup(func() {
		cancel()
		if err := <-done; err != nil {
			t.Errorf("the listener ended with %v", err)
		}
	})
	return addr
}

func exchange(t *testing.T, conn net.Conn, r *bufio.Reader, msg string) AckReply {
	t.Helper()
	if err := WriteFrame(conn, []byte(msg)); err != nil {
		t.Fatal(err)
	}
	_ = conn.SetReadDeadline(time.Now().Add(5 * time.Second))
	raw, err := ReadFrame(r, 1<<20)
	if err != nil {
		t.Fatal(err)
	}
	reply, err := ReadAck(raw)
	if err != nil {
		t.Fatal(err)
	}
	return reply
}

func TestListenerStoresBeforeItAcknowledges(t *testing.T) {
	store := &memoryStore{}
	addr := listen(t, []netip.Prefix{netip.MustParsePrefix("127.0.0.1/32")}, store)
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	r := bufio.NewReader(conn)
	if reply := exchange(t, conn, r, adt); reply.Code != "AA" || reply.ControlID != "MSG00001" {
		t.Fatalf("stored message answered %+v", reply)
	}
	if len(store.messages) != 1 || store.messages[0] != adt {
		t.Fatalf("store holds %q", store.messages)
	}
	// No header: rejected, nothing stored.
	if reply := exchange(t, conn, r, "PID|1"); reply.Code != "AR" {
		t.Fatalf("headless message answered %+v", reply)
	}
	// Too large: rejected, the stream still in step.
	if reply := exchange(t, conn, r, strings.Replace(adt, "SMITH", strings.Repeat("S", 5000), 1)); reply.Code != "AR" || reply.ControlID != "MSG00001" {
		t.Fatalf("large message answered %+v", reply)
	}
	// The store full: rejected, so the sender sends again.
	store.mu.Lock()
	store.full = true
	store.mu.Unlock()
	if reply := exchange(t, conn, r, adt); reply.Code != "AR" {
		t.Fatalf("message to a full store answered %+v", reply)
	}
	store.mu.Lock()
	store.full = false
	store.mu.Unlock()
	// Enhanced mode: a commit acknowledgement where MSH-15 asks for one.
	enhanced := strings.Replace(adt, "|P|2.5.1", "|P|2.5.1|||AL|NE", 1)
	if reply := exchange(t, conn, r, enhanced); reply.Code != "CA" {
		t.Fatalf("enhanced message answered %+v", reply)
	}
	if len(store.messages) != 2 {
		t.Fatalf("store holds %d messages", len(store.messages))
	}
}

func TestListenerClosesOnUnlistedSenders(t *testing.T) {
	store := &memoryStore{}
	addr := listen(t, []netip.Prefix{netip.MustParsePrefix("10.9.9.0/24")}, store)
	conn, err := net.Dial("tcp", addr)
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	_ = WriteFrame(conn, []byte(adt))
	_ = conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	if _, err := ReadFrame(bufio.NewReader(conn), 1<<20); err == nil {
		t.Fatal("an unlisted sender was answered")
	}
	if len(store.messages) != 0 {
		t.Fatal("an unlisted sender's message was stored")
	}
}
