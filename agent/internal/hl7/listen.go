package hl7

// The listener (D308): an HL7 feed (ADT, SIU, ORU and the rest) sent by a hospital's system to
// this agent over MLLP, on the customer's network. The host's owner names the address it listens
// on and the senders it takes (configuration, per connection); the cell never opens a port.
//
//   - A connection from an address the owner does not list is closed at once.
//   - Each message is answered once it is durable: stored (the spool, encrypted, fsynced) and
//     only then acknowledged AA, so a message the sender was told is received survives a crash
//     of this host. One that cannot be stored now (the spool full) is answered AR, which a
//     sender resends; one with no header, or larger than the bound, AR with the reason.
//   - Enhanced mode (MSH-15 given): the commit acknowledgement (CA, CR) as MSH-15 asks for it,
//     AL always, NE never, ER on failure, SU on success. An application acknowledgement (MSH-16)
//     is not sent: the message's effect is the cell's, after.
//   - One message at a time on each connection, as MLLP has it; a connection idle past the bound
//     is closed. TLS where the owner gives a certificate, and the senders' certificates checked
//     against a CA where it gives one.

import (
	"bufio"
	"context"
	"crypto/tls"
	"errors"
	"fmt"
	"log/slog"
	"net"
	"net/netip"
	"sync"
	"sync/atomic"
	"time"
)

// ErrFull is a store with no room now: the sender is told to send again.
var ErrFull = errors.New("the store is full")

const (
	// DefaultMaxMessageBytes bounds one message: within the tunnel's frame bound once encoded.
	DefaultMaxMessageBytes = 2 << 20
	defaultMaxConnections  = 32
	defaultIdle            = 10 * time.Minute
	writeWithin            = 30 * time.Second
)

// ListenConfig is what the host's owner configured for one connection's feed.
type ListenConfig struct {
	// Address is host:port to listen on (":2575" every interface).
	Address string
	// Senders are the addresses that may send; any other connection is closed.
	Senders []netip.Prefix
	// TLS listens with TLS where set (its certificate, and client certificates where it checks them).
	TLS             *tls.Config
	MaxMessageBytes int
	MaxConnections  int
	Idle            time.Duration
}

// Store keeps a message durably, or says why not (ErrFull: no room now).
type Store func(message []byte, receivedAt time.Time) error

// Listener receives one connection's feed.
type Listener struct {
	Config  ListenConfig
	Store   Store
	Started func() error
	Logger  *slog.Logger
	// Now is the clock; nil is time.Now.
	Now func() time.Time

	seq atomic.Uint64
}

func (l *Listener) now() time.Time {
	if l.Now != nil {
		return l.Now()
	}
	return time.Now()
}

// Run listens until ctx ends, or the address cannot be listened on.
func (l *Listener) Run(ctx context.Context) error {
	cfg := l.Config
	if cfg.MaxMessageBytes <= 0 {
		cfg.MaxMessageBytes = DefaultMaxMessageBytes
	}
	if cfg.MaxConnections <= 0 {
		cfg.MaxConnections = defaultMaxConnections
	}
	if cfg.Idle <= 0 {
		cfg.Idle = defaultIdle
	}
	var lc net.ListenConfig
	ln, err := lc.Listen(ctx, "tcp", cfg.Address)
	if err != nil {
		return fmt.Errorf("cannot listen on %s: %w", cfg.Address, err)
	}
	if cfg.TLS != nil {
		ln = tls.NewListener(ln, cfg.TLS)
	}
	var wg sync.WaitGroup
	defer wg.Wait()
	var mu sync.Mutex
	open := map[net.Conn]struct{}{}
	stop := context.AfterFunc(ctx, func() {
		ln.Close()
		mu.Lock()
		for c := range open {
			c.Close()
		}
		mu.Unlock()
	})
	defer stop()
	defer ln.Close()
	if l.Started != nil {
		if err := l.Started(); err != nil {
			return err
		}
	}
	for {
		conn, err := ln.Accept()
		if err != nil {
			if ctx.Err() != nil {
				return nil
			}
			var ne net.Error
			if errors.As(err, &ne) && ne.Timeout() {
				continue
			}
			return err
		}
		if !l.allowed(conn.RemoteAddr()) {
			l.log().Warn("an HL7 sender the owner does not list was refused", "event", "agent.hl7_sender_refused")
			conn.Close()
			continue
		}
		mu.Lock()
		if len(open) >= cfg.MaxConnections {
			mu.Unlock()
			conn.Close()
			continue
		}
		open[conn] = struct{}{}
		mu.Unlock()
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer func() {
				mu.Lock()
				delete(open, conn)
				mu.Unlock()
				conn.Close()
			}()
			l.serve(ctx, conn, cfg)
		}()
	}
}

func (l *Listener) log() *slog.Logger {
	if l.Logger != nil {
		return l.Logger
	}
	return slog.Default()
}

func (l *Listener) allowed(addr net.Addr) bool {
	tcp, ok := addr.(*net.TCPAddr)
	if !ok {
		return false
	}
	ip, ok := netip.AddrFromSlice(tcp.IP)
	if !ok {
		return false
	}
	ip = ip.Unmap()
	for _, p := range l.Config.Senders {
		if p.Contains(ip) {
			return true
		}
	}
	return false
}

// controlID is an acknowledgement's own control id: unique on this host, at most 20 characters.
func (l *Listener) controlID(at time.Time) string {
	id := fmt.Sprintf("S%d%04d", at.Unix(), l.seq.Add(1)%10_000)
	if len(id) > 20 {
		id = id[:20]
	}
	return id
}

// serve answers one sender's messages in turn.
func (l *Listener) serve(ctx context.Context, conn net.Conn, cfg ListenConfig) {
	r := bufio.NewReaderSize(conn, 64<<10)
	for ctx.Err() == nil {
		_ = conn.SetReadDeadline(time.Now().Add(cfg.Idle))
		msg, err := ReadFrame(r, cfg.MaxMessageBytes)
		if err != nil && !errors.Is(err, ErrTooLarge) {
			return
		}
		at := l.now()
		h, herr := ParseHeader(msg)
		if herr != nil {
			h = DefaultHeader()
		}
		var code, text string
		stored := false
		switch {
		case errors.Is(err, ErrTooLarge):
			code, text = "R", fmt.Sprintf("the message is larger than %d bytes", cfg.MaxMessageBytes)
		case herr != nil:
			code, text = "R", "the message does not start with its MSH segment"
		default:
			switch serr := l.Store(msg, at); {
			case serr == nil:
				code, stored = "A", true
			case errors.Is(serr, ErrFull):
				code, text = "R", "the receiver cannot store the message now: send it again"
			default:
				l.log().Error("an HL7 message could not be stored", "event", "agent.hl7_store_failed")
				code, text = "R", "the receiver could not store the message: send it again"
			}
		}
		enhanced, accept := h.Enhanced()
		if enhanced {
			// Commit acknowledgement as MSH-15 asks for it.
			send := accept == "AL" || (accept == "SU" && stored) || (accept == "ER" && !stored)
			if !send {
				continue
			}
			code = "C" + code
		} else {
			code = "A" + code
		}
		_ = conn.SetWriteDeadline(time.Now().Add(writeWithin))
		if WriteFrame(conn, h.Ack(code, l.controlID(at), at, text)) != nil {
			return
		}
	}
}
