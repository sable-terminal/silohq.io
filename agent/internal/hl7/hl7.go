// Package hl7 is what the agent needs of HL7 version 2 (D308): MLLP framing, a message's header
// (MSH) read in its own encoding characters, and acknowledgements built and read. The cell
// parses and writes the rest of a message; the agent carries messages and answers for them.
//
//   - MLLP frames a message between a vertical tab (0x0b) and a file separator and carriage
//     return (0x1c 0x0d). Bytes before a start are skipped; a frame larger than the bound is
//     refused, never cut.
//   - The header's fields are counted as the standard counts them: MSH-1 is the field separator,
//     MSH-2 the encoding characters, MSH-9 the message type, MSH-10 the control id, MSH-15 and
//     MSH-16 the acknowledgement types asked for.
//   - An acknowledgement is an ACK whose MSA names the verdict (AA or CA accepted, AE or CE an
//     error, AR or CR rejected) and the control id of the message it answers, written in the
//     encoding characters of the message it answers.
package hl7

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"io"
	"strings"
	"time"
)

const (
	StartBlock = 0x0b
	EndBlock   = 0x1c
	CR         = 0x0d
)

var (
	// ErrTooLarge is a frame longer than the bound.
	ErrTooLarge = errors.New("the HL7 message is larger than the bound")
	// ErrNoHeader is a message that does not start with its MSH segment.
	ErrNoHeader = errors.New("an HL7 message starts with its MSH segment")
	// ErrNotAck is a reply that is not an acknowledgement.
	ErrNotAck = errors.New("the reply is not an HL7 acknowledgement")
)

// ReadFrame reads the next MLLP frame's message. Bytes before a start block are skipped. At
// most max bytes are taken: a longer frame is read to its end and refused (ErrTooLarge, with
// its first max bytes, so its header can be answered), and the stream stays in step.
func ReadFrame(r *bufio.Reader, max int) ([]byte, error) {
	for {
		b, err := r.ReadByte()
		if err != nil {
			return nil, err
		}
		if b == StartBlock {
			break
		}
	}
	var msg []byte
	tooLarge := false
	for {
		b, err := r.ReadByte()
		if err != nil {
			if err == io.EOF {
				return nil, io.ErrUnexpectedEOF
			}
			return nil, err
		}
		if b == EndBlock {
			next, err := r.ReadByte()
			if err != nil {
				return nil, io.ErrUnexpectedEOF
			}
			if next == CR {
				if tooLarge {
					return msg, ErrTooLarge
				}
				return msg, nil
			}
			// A file separator inside the message: kept, and the byte after it read again.
			if err := r.UnreadByte(); err != nil {
				return nil, err
			}
		}
		if b == StartBlock {
			// A new start before an end: the unfinished frame is dropped.
			msg, tooLarge = msg[:0], false
			continue
		}
		if len(msg) >= max {
			tooLarge = true
			continue
		}
		msg = append(msg, b)
	}
}

// WriteFrame writes a message as one MLLP frame.
func WriteFrame(w io.Writer, msg []byte) error {
	frame := make([]byte, 0, len(msg)+3)
	frame = append(append(append(frame, StartBlock), msg...), EndBlock, CR)
	_, err := w.Write(frame)
	return err
}

// Header is what the agent reads of a message's MSH segment: the raw text of each field, in
// the message's own encoding.
type Header struct {
	Field, Component, Repetition, Escape, Subcomponent byte
	// fields[n] is MSH-n's raw text (fields[1] the field separator, fields[2] the encoding characters).
	fields []string
}

// ParseHeader reads the MSH segment at the message's start.
func ParseHeader(msg []byte) (Header, error) {
	msg = bytes.TrimPrefix(msg, []byte("\xef\xbb\xbf"))
	line := msg
	if i := bytes.IndexAny(msg, "\r\n"); i >= 0 {
		line = msg[:i]
	}
	if len(line) < 8 || !bytes.HasPrefix(line, []byte("MSH")) {
		return Header{}, ErrNoHeader
	}
	h := Header{Field: line[3], Component: line[4], Repetition: line[5], Escape: line[6], Subcomponent: '&'}
	if line[7] != h.Field {
		h.Subcomponent = line[7]
	}
	for _, c := range []byte{h.Component, h.Repetition, h.Escape} {
		if c == h.Field || c == '\r' || c == '\n' {
			return Header{}, ErrNoHeader
		}
	}
	parts := strings.Split(string(line[4:]), string(h.Field))
	h.fields = append([]string{"", string(h.Field)}, parts...)
	return h, nil
}

// Get is MSH-n's raw text, or "".
func (h Header) Get(n int) string {
	if n < 1 || n >= len(h.fields) {
		return ""
	}
	return h.fields[n]
}

// ComponentOf is MSH-n's c-th component (counting from 1), its first subcomponent, as raw text.
func (h Header) ComponentOf(n, c int) string {
	parts := strings.Split(h.Get(n), string(h.Component))
	if c < 1 || c > len(parts) {
		return ""
	}
	sub := parts[c-1]
	if i := strings.IndexByte(sub, h.Subcomponent); i >= 0 {
		sub = sub[:i]
	}
	return sub
}

// ControlID is MSH-10.
func (h Header) ControlID() string { return h.Get(10) }

// MessageType is MSH-9's type and trigger event, as ADT^A08 ("ADT" where there is no event).
func (h Header) MessageType() string {
	t, e := h.ComponentOf(9, 1), h.ComponentOf(9, 2)
	if e == "" {
		return t
	}
	return t + "^" + e
}

// Enhanced says whether the sender asked for enhanced-mode acknowledgement (MSH-15 given), and
// when it wants the commit acknowledgement: AL always, NE never, ER on error, SU on success.
func (h Header) Enhanced() (enhanced bool, accept string) {
	accept = strings.ToUpper(strings.TrimSpace(h.Get(15)))
	return accept != "", accept
}

// escape writes text so that none of the message's delimiters, nor a line break, is read as one.
func (h Header) escape(text string) string {
	var b strings.Builder
	esc := string(h.Escape)
	for i := 0; i < len(text); i++ {
		switch c := text[i]; c {
		case h.Escape:
			b.WriteString(esc + "E" + esc)
		case h.Field:
			b.WriteString(esc + "F" + esc)
		case h.Component:
			b.WriteString(esc + "S" + esc)
		case h.Subcomponent:
			b.WriteString(esc + "T" + esc)
		case h.Repetition:
			b.WriteString(esc + "R" + esc)
		case '\r', '\n':
			b.WriteString(esc + ".br" + esc)
		default:
			b.WriteByte(c)
		}
	}
	return b.String()
}

// Time is HL7's timestamp, in UTC with its offset.
func Time(at time.Time) string { return at.UTC().Format("20060102150405") + "+0000" }

// Ack is the acknowledgement of a message with this header: code (AA, AE, AR, CA, CE or CR),
// a control id of its own, and text saying why where it is not accepted. The applications and
// facilities are the message's, swapped; the version and processing id are its own.
func (h Header) Ack(code, controlID string, at time.Time, text string) []byte {
	f := string(h.Field)
	enc := string([]byte{h.Component, h.Repetition, h.Escape, h.Subcomponent})
	event := h.ComponentOf(9, 2)
	msgType := "ACK"
	if event != "" {
		msgType += string(h.Component) + event + string(h.Component) + "ACK"
	}
	processing := h.Get(11)
	if processing == "" {
		processing = "P"
	}
	version := h.Get(12)
	if version == "" {
		version = "2.5.1"
	}
	msh := strings.Join([]string{"MSH", enc, h.Get(5), h.Get(6), h.Get(3), h.Get(4), Time(at), "", msgType, h.escape(controlID), processing, version}, f)
	msa := "MSA" + f + code + f + h.ControlID()
	if text != "" {
		msa += f + h.escape(text)
	}
	return []byte(msh + "\r" + msa + "\r")
}

// DefaultHeader is the header assumed for a message whose own does not read, to answer it.
func DefaultHeader() Header {
	h, _ := ParseHeader([]byte("MSH|^~\\&"))
	return h
}

// AckReply is what an acknowledgement says.
type AckReply struct {
	Code      string
	ControlID string
	// ErrorCode is the error's code (ERR-3.1, else MSA-6.1), from HL7's table 0357: never its text.
	ErrorCode string
}

// Accepted says whether the verdict is AA or CA.
func (a AckReply) Accepted() bool { return a.Code == "AA" || a.Code == "CA" }

// ReadAck reads an acknowledgement's verdict.
func ReadAck(msg []byte) (AckReply, error) {
	h, err := ParseHeader(msg)
	if err != nil {
		return AckReply{}, err
	}
	var reply AckReply
	found := false
	for _, line := range strings.FieldsFunc(string(msg), func(r rune) bool { return r == '\r' || r == '\n' }) {
		parts := strings.Split(line, string(h.Field))
		component := func(i int) string {
			if i >= len(parts) {
				return ""
			}
			v := parts[i]
			if j := strings.IndexByte(v, h.Component); j >= 0 {
				v = v[:j]
			}
			return v
		}
		switch parts[0] {
		case "MSA":
			found = true
			reply.Code, reply.ControlID = component(1), component(2)
			if reply.ErrorCode == "" {
				reply.ErrorCode = component(6)
			}
		case "ERR":
			if code := component(3); code != "" {
				reply.ErrorCode = code
			}
		}
	}
	switch reply.Code {
	case "AA", "AE", "AR", "CA", "CE", "CR":
	default:
		found = false
	}
	if !found {
		return AckReply{}, ErrNotAck
	}
	if len(reply.ErrorCode) > 20 {
		reply.ErrorCode = reply.ErrorCode[:20]
	}
	return reply, nil
}

// Describe names a header for logs: the message type and nothing of its content.
func (h Header) Describe() string { return fmt.Sprintf("%s v%s", h.MessageType(), h.Get(12)) }
