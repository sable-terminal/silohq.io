package work

// opcua.history (D311): the raw values a server's historian keeps for variable nodes, read with
// HistoryRead (ReadRawModified, never modified values) from Start (included) to End (excluded),
// in pages the server sizes, by continuation point. Each value is a row: its node's address (the
// series), its source time (the server's where the source gave none) and its value; a value
// whose status is not good is a row with no value, a gap. More values than MaxValues across the
// nodes are reported truncated, and the server's continuation points are released, never left
// held.

import (
	"bytes"
	"context"
	"encoding/json"
	"time"

	"github.com/gopcua/opcua"
	"github.com/gopcua/opcua/id"
	"github.com/gopcua/opcua/ua"

	"silohq.io/agent/internal/protocol"
)

const (
	maxOPCUAHistoryNodes  = 100
	maxOPCUAHistoryValues = 1_000_000
	// opcuaHistoryPage is the most values asked of a server at once; it may send fewer.
	opcuaHistoryPage = 10_000
)

// historyValue is one node to read. Its data encoding is sent empty, never absent: gopcua writes
// an absent qualified name as no bytes, which a server cannot decode.
func historyValue(node *ua.NodeID, continuation []byte) []*ua.HistoryReadValueID {
	return []*ua.HistoryReadValueID{{NodeID: node, DataEncoding: &ua.QualifiedName{}, ContinuationPoint: continuation}}
}

// historyRead sends one HistoryRead of raw values, or releases continuation points.
func historyRead(ctx context.Context, client *opcua.Client, nodes []*ua.HistoryReadValueID, details *ua.ReadRawModifiedDetails, release bool) (*ua.HistoryReadResponse, error) {
	req := &ua.HistoryReadRequest{
		TimestampsToReturn:        ua.TimestampsToReturnBoth,
		ReleaseContinuationPoints: release,
		NodesToRead:               nodes,
		HistoryReadDetails: &ua.ExtensionObject{
			TypeID:       ua.NewFourByteExpandedNodeID(0, id.ReadRawModifiedDetails_Encoding_DefaultBinary),
			EncodingMask: ua.ExtensionObjectBinary,
			Value:        details,
		},
	}
	var res *ua.HistoryReadResponse
	err := client.Send(ctx, req, func(v ua.Response) error {
		r, ok := v.(*ua.HistoryReadResponse)
		if !ok {
			return ua.StatusBadUnexpectedError
		}
		res = r
		return nil
	})
	return res, err
}

// History runs an opcua.history and emits rows of values, then done; or one error frame.
func (o *OPCUA) History(ctx context.Context, payload json.RawMessage, emit Emit) error {
	var read protocol.OPCUAHistory
	if err := json.NewDecoder(bytes.NewReader(payload)).Decode(&read); err != nil {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	if len(read.Nodes) == 0 || len(read.Nodes) > maxOPCUAHistoryNodes {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	for _, n := range read.Nodes {
		if _, _, ok := parseNodeAddress(n); !ok {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
	}
	start, errStart := time.Parse(time.RFC3339Nano, read.Start)
	end, errEnd := time.Parse(time.RFC3339Nano, read.End)
	if errStart != nil || errEnd != nil || !end.After(start) {
		return emit(protocol.NewError(protocol.Integrity, ""))
	}
	limit := read.MaxValues
	if limit <= 0 || limit > maxOPCUAHistoryValues {
		limit = maxOPCUAHistoryValues
	}
	sess, _, failure := o.connect(ctx, read.OPCUAServer)
	if failure != nil {
		return emit(*failure)
	}
	defer sess.client.Close(context.Background())

	rows := make([]map[string]any, 0)
	truncated := false
	flush := func() error {
		for len(rows) >= protocol.RowsPerFrame {
			if err := emit(protocol.NewRows(rows[:protocol.RowsPerFrame])); err != nil {
				return err
			}
			rows = rows[protocol.RowsPerFrame:]
		}
		return nil
	}
	count := 0
	for _, address := range read.Nodes {
		node, ok := sess.resolve(address)
		if !ok {
			// The namespace is not on the server: the node is not found.
			return emit(protocol.NewError(protocol.SourceRefused, ""))
		}
		var continuation []byte
		for {
			details := &ua.ReadRawModifiedDetails{StartTime: start, EndTime: end, NumValuesPerNode: uint32(min(opcuaHistoryPage, limit-count+1))}
			res, err := historyRead(ctx, sess.client, historyValue(node, continuation), details, false)
			if err != nil || res == nil || len(res.Results) != 1 {
				return emit(protocol.NewError(protocol.SourceRefused, ""))
			}
			result := res.Results[0]
			if result.StatusCode != ua.StatusOK && result.StatusCode != ua.StatusGoodMoreData && result.StatusCode != ua.StatusGoodNoData {
				return emit(protocol.NewError(protocol.SourceRefused, ""))
			}
			if result.HistoryData != nil {
				data, isData := result.HistoryData.Value.(*ua.HistoryData)
				if !isData {
					return emit(protocol.NewError(protocol.SourceRefused, ""))
				}
				for _, dv := range data.DataValues {
					if count >= limit {
						truncated = true
						break
					}
					at := dv.SourceTimestamp
					if at.IsZero() {
						at = dv.ServerTimestamp
					}
					// The server keeps End out as Part 11 says; a server that does not is kept to it here.
					if at.Before(start) || !at.Before(end) {
						continue
					}
					var value any
					if dv.Status == ua.StatusOK || dv.Status&0xC0000000 == 0 {
						value = jsonValue(dv.Value)
					}
					rows = append(rows, map[string]any{"node": address, "t": at.UTC().Format(time.RFC3339Nano), "v": value})
					count++
				}
				if err := flush(); err != nil {
					return err
				}
			}
			continuation = result.ContinuationPoint
			if truncated || len(continuation) == 0 {
				break
			}
		}
		if truncated {
			if len(continuation) > 0 {
				// Released, so the server frees what it held for the read.
				_, _ = historyRead(ctx, sess.client, historyValue(node, continuation), &ua.ReadRawModifiedDetails{StartTime: start, EndTime: end}, true)
			}
			break
		}
	}
	if len(rows) > 0 {
		if err := emit(protocol.NewRows(rows)); err != nil {
			return err
		}
	}
	return emit(protocol.NewDone(count, truncated))
}
