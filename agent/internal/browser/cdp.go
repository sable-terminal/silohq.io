// Package browser runs a recorded browser session (D327) for a system with no API, database or
// file to read or write: the Chromium-based browser installed on this host (Chrome, Chromium or
// Edge, which its owner names in the configuration), headless, driven over the Chrome DevTools
// Protocol on a private pipe (--remote-debugging-pipe), never a debugging port another process on
// the host could reach.
//
// This file is the protocol's client: messages are JSON, each ended by a NUL byte, commands
// written to the browser's descriptor 3 and answers and events read from its descriptor 4. A
// command carries an id and is answered once; an event carries a method and, for a page or worker
// the client attached to, its session id. Nothing here knows a page.
package browser

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"sync"
	"sync/atomic"
)

// maxMessage bounds one message from the browser: an answer the session asked for (its scripts
// bound what they return) or an event.
const maxMessage = 32 << 20

// errClosed is the browser gone: its pipe closed, or the run over.
var errClosed = errors.New("the browser closed")

// cdpError is the browser's refusal of a command. Its message can quote the page, so it is never
// sent to the cell or logged; only that a command failed is.
type cdpError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

func (e *cdpError) Error() string { return fmt.Sprintf("the browser refused a command (%d)", e.Code) }

type reply struct {
	result json.RawMessage
	err    *cdpError
}

// event is a notification from the browser.
type event struct {
	Session string
	Method  string
	Params  json.RawMessage
}

type conn struct {
	w   io.WriteCloser
	wmu sync.Mutex

	next    atomic.Int64
	mu      sync.Mutex
	pending map[int64]chan reply
	closed  chan struct{}
	once    sync.Once

	// onEvent sees each event in the order it arrives, on the reader's goroutine: it must not
	// block or call the browser itself (a handler that must answer starts its own goroutine).
	onEvent func(event)
}

func newConn(w io.WriteCloser, r io.Reader, onEvent func(event)) *conn {
	c := &conn{w: w, pending: map[int64]chan reply{}, closed: make(chan struct{}), onEvent: onEvent}
	go c.read(r)
	return c
}

// close ends the conversation: every waiting command is answered errClosed.
func (c *conn) close() {
	c.once.Do(func() {
		close(c.closed)
		_ = c.w.Close()
	})
}

func (c *conn) read(r io.Reader) {
	defer c.close()
	br := bufio.NewReaderSize(r, 64<<10)
	for {
		msg, err := readMessage(br)
		if err != nil {
			return
		}
		var m struct {
			ID        int64           `json:"id"`
			Result    json.RawMessage `json:"result"`
			Error     *cdpError       `json:"error"`
			Method    string          `json:"method"`
			Params    json.RawMessage `json:"params"`
			SessionID string          `json:"sessionId"`
		}
		if json.Unmarshal(msg, &m) != nil {
			return
		}
		if m.ID != 0 {
			c.mu.Lock()
			ch := c.pending[m.ID]
			delete(c.pending, m.ID)
			c.mu.Unlock()
			if ch != nil {
				ch <- reply{result: m.Result, err: m.Error}
			}
			continue
		}
		if m.Method != "" && c.onEvent != nil {
			c.onEvent(event{Session: m.SessionID, Method: m.Method, Params: m.Params})
		}
	}
}

// readMessage reads up to the next NUL, refusing a message over the bound.
func readMessage(br *bufio.Reader) ([]byte, error) {
	var msg []byte
	for {
		chunk, err := br.ReadSlice(0)
		if len(msg)+len(chunk) > maxMessage {
			return nil, errors.New("a message from the browser is over the bound")
		}
		msg = append(msg, chunk...)
		if err == nil {
			return msg[:len(msg)-1], nil
		}
		if !errors.Is(err, bufio.ErrBufferFull) {
			return nil, err
		}
	}
}

// call sends a command and waits for its answer, decoding the result into out (nil: ignored).
func (c *conn) call(ctx context.Context, session, method string, params any, out any) error {
	id := c.next.Add(1)
	var raw json.RawMessage
	if params != nil {
		b, err := json.Marshal(params)
		if err != nil {
			return err
		}
		raw = b
	}
	msg, err := json.Marshal(struct {
		ID        int64           `json:"id"`
		SessionID string          `json:"sessionId,omitempty"`
		Method    string          `json:"method"`
		Params    json.RawMessage `json:"params,omitempty"`
	}{id, session, method, raw})
	if err != nil {
		return err
	}
	return c.roundTrip(ctx, id, append(msg, 0), out)
}

// roundTrip writes one whole message (NUL included) under id and waits for its answer.
func (c *conn) roundTrip(ctx context.Context, id int64, msg []byte, out any) error {
	ch := make(chan reply, 1)
	c.mu.Lock()
	c.pending[id] = ch
	c.mu.Unlock()
	forget := func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}
	select {
	case <-c.closed:
		forget()
		return errClosed
	default:
	}
	c.wmu.Lock()
	_, err := c.w.Write(msg)
	c.wmu.Unlock()
	if err != nil {
		forget()
		return errClosed
	}
	select {
	case r := <-ch:
		if r.err != nil {
			return r.err
		}
		if out != nil && len(r.result) > 0 {
			return json.Unmarshal(r.result, out)
		}
		return nil
	case <-ctx.Done():
		forget()
		return ctx.Err()
	case <-c.closed:
		forget()
		return errClosed
	}
}
