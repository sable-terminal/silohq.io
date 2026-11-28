package tunnel

// An HL7 v2 feed as a capture (D308): the cell leases the connection's hl7v2 slot to this agent
// with cdc.start, and the agent listens where its owner configured the connection's feed
// (configuration connections.<id>.hl7). An agent with no feed configured for the connection
// refuses the lease (not_configured), so the cell offers it to another of the pool: the one on
// the host the hospital's system sends to.
//
// Each message is spooled as one record (encrypted, fsynced) before it is acknowledged, and the
// spool is told the source has let it go: the spool holds the only copy, so it is kept until
// the cell has it, through a dropped tunnel or a restart. Records go up the capture stream as
// hl7 frames, in order, each with its position: a number that only grows (the time it was
// received in microseconds, or one past the last), written as positions are.

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"sync"
	"time"

	"silohq.io/agent/internal/cdc"
	"silohq.io/agent/internal/hl7"
	"silohq.io/agent/internal/protocol"
	"silohq.io/agent/internal/spool"
)

// hl7Frame is one received message as it goes up: its position, when it was received, and its
// bytes (base64: a message may be in a character set other than UTF-8, which its MSH-18 names).
type hl7Frame struct {
	Type       string    `json:"type"`
	Position   string    `json:"position"`
	ReceivedAt time.Time `json:"receivedAt"`
	Message    string    `json:"message"`
}

// hl7Source is the listener as a capture's reader: nothing to acknowledge on a source that has
// let go of what it sent, and never at risk.
type hl7Source struct{ listener *hl7.Listener }

func (s *hl7Source) Run(ctx context.Context) error { return s.listener.Run(ctx) }
func (s *hl7Source) Ack(string) error              { return nil }
func (s *hl7Source) AtRiskNow() bool               { return false }

// lsn writes an order as a position.
func lsn(order uint64) string { return fmt.Sprintf("%X/%X", order>>32, uint32(order)) }

// ensureListener is the slot's listener, started if it is not running.
func (c *Client) ensureListener(frame protocol.Down) (*reader, *protocol.Error) {
	c.cdc.mu.Lock()
	defer c.cdc.mu.Unlock()
	if r := c.cdc.readers[frame.SlotID]; r != nil {
		return r, nil
	}
	if len(c.cdc.readers)+len(c.cdc.telemetry) >= protocol.MaxCDCReaders {
		refusal := protocol.NewError(protocol.Capacity, "")
		return nil, &refusal
	}
	if c.settings.HL7Listeners == nil {
		refusal := protocol.NewError(protocol.NotConfigured, "")
		return nil, &refusal
	}
	cfg, known, err := c.settings.HL7Listeners(frame.ConnectionID)
	log := c.settings.Logger.With("slot_id", frame.SlotID)
	if err != nil {
		log.Warn("the connection's HL7 listener is misconfigured", "event", "agent.hl7_config", "error", err.Error())
		known = false
	}
	if !known {
		refusal := protocol.NewError(protocol.NotConfigured, "")
		return nil, &refusal
	}
	queue, err := c.settings.Spool.Queue(frame.SlotID)
	if err != nil {
		refusal := protocol.NewError(protocol.Internal, "")
		return nil, &refusal
	}
	// Orders only grow: past what the cell acknowledged and what the spool holds.
	var last uint64
	if order, err := cdc.Order(frame.Position); frame.Position != "" && err == nil {
		last = order
	}
	if order, _ := queue.LastFinal(); order > last {
		last = order
	}
	var mu sync.Mutex
	store := func(message []byte, at time.Time) error {
		mu.Lock()
		defer mu.Unlock()
		order := max(last+1, uint64(at.UnixMicro()))
		position := lsn(order)
		raw, err := protocol.Marshal(hl7Frame{Type: "hl7", Position: position, ReceivedAt: at.UTC(), Message: base64.StdEncoding.EncodeToString(message)})
		if err != nil {
			return err
		}
		if err := queue.Append(spool.Record{Order: order, Final: true, Position: position, CommittedAt: at, Changes: 1, Frame: raw}, false); err != nil {
			if errors.Is(err, spool.ErrFull) {
				return hl7.ErrFull
			}
			return err
		}
		// Durable before it is acknowledged; and the sender will not send it again.
		if err := queue.Flush(); err != nil {
			return err
		}
		_ = queue.SourceConfirmed(order)
		last = order
		return nil
	}
	rctx, cancel := context.WithCancel(c.root)
	r := &reader{slotID: frame.SlotID, cancel: cancel, queue: queue, done: make(chan struct{})}
	listener := &hl7.Listener{Config: cfg, Store: store, Logger: log, Started: func() error { r.streaming.Store(true); return nil }}
	r.pg = &hl7Source{listener: listener}
	c.cdc.readers[frame.SlotID] = r
	go func() {
		defer close(r.done)
		if err := listener.Run(rctx); err != nil && rctx.Err() == nil {
			// The address cannot be listened on (taken, or not this host's): the agent's log says which.
			log.Warn("the HL7 listener stopped", "event", "agent.hl7_listen_failed", "error", err.Error())
			r.outcome.Store(any(protocol.NewError(protocol.Internal, "")))
		}
		c.cdc.mu.Lock()
		if c.cdc.readers[frame.SlotID] == r {
			delete(c.cdc.readers, frame.SlotID)
		}
		c.cdc.mu.Unlock()
	}()
	return r, nil
}
