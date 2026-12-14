package work

// Files written (D350): files.write on a file share, beneath the folders the host's owner lets
// files be written to (configuration fileWriteRoots; none, nothing is written), and sftp.write on
// an SFTP server the owner allows. The cell drops a plan's records as one file and an undo
// withdraws it; here each statement is carried out exactly as the grant actions signed covers it.
//
//   - Only on the execution grant signed for exactly these statements (package grant). A grant
//     runs once.
//   - A file is written whole and never over another: opened to create, exclusively. One already
//     there holding exactly the same bytes is this write, retried (existed); any other is left as
//     it is (exists). Once written it is read back, and its size and SHA-256 are what is reported.
//   - A file is removed only while it holds exactly the bytes whose SHA-256 the statement names:
//     not there is gone, other bytes is changed, and neither is removed.
//   - A statement's own bytes must match its SHA-256, and are at most MaxWriteBytes.
//
// D326: a Silo's files kept on a file share or an SFTP server, in the Silo's own folder (one whose
// path has a part named silo_...), on the grant actions signs for that Silo's store. There a file is
// replaced whole (written beside it, then renamed over it), written in parts (each at its offset
// beside the file, the first beginning it afresh; commit renames it over the file), or unlinked
// whatever it holds. The folders are made where missing, beneath a root files may be written to.
// Each part is at most MaxPartBytes, so it fits a work frame.

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"io"
	"strings"

	"silohq.io/agent/internal/protocol"
)

// MaxWriteBytes bounds a file written: the cell's own bound, 10 MiB.
const MaxWriteBytes = 10 << 20

// MaxPartBytes bounds the bytes of one replace or part statement (D326): within a work frame once base64.
const MaxPartBytes = 2 << 20

// maxFileStatements bounds the statements in one piece of work.
const maxFileStatements = 100

type fileStatement struct {
	ID            string `json:"id"`
	Kind          string `json:"kind"`
	Directory     string `json:"directory"`
	Name          string `json:"name"`
	ContentBase64 string `json:"contentBase64,omitempty"`
	SHA256        string `json:"sha256,omitempty"`
	// D326: where a part goes in the file, and whether it begins the file afresh.
	Offset int64 `json:"offset,omitempty"`
	First  bool  `json:"first,omitempty"`
}

// fileStore is where statements are carried out: this host's file system, or an SFTP session.
type fileStore interface {
	// path joins a statement's directory and name, or refuses them.
	path(directory, name string) (string, *protocol.Error)
	// create opens a new file to write, failing where one is there already.
	create(path string) (io.WriteCloser, error)
	// read returns a regular file's bytes up to the bound; exists is false where nothing is there.
	read(path string, max int64) (content []byte, exists bool, err error)
	remove(path string) error
	// D326, a Silo's own folder: its folders made where missing; bytes written at an offset of a file (first:
	// the file begun afresh); a file renamed over any of the other's name; a regular file's size.
	makeFolders(directory string) *protocol.Error
	writeAt(path string, offset int64, first bool, content []byte) error
	renameOver(from, to string) error
	size(path string) (bytes int64, exists bool, err error)
}

// siloFolder reports whether a directory is a Silo's own (D326): one of its parts is named silo_...
func siloFolder(directory string) bool {
	for _, part := range strings.Split(directory, "/") {
		if strings.HasPrefix(part, "silo_") && len(part) > len("silo_") {
			return true
		}
	}
	return false
}

func sumHex(b []byte) string {
	s := sha256.Sum256(b)
	return hex.EncodeToString(s[:])
}

// decodeFileStatements reads the statements, each well formed, or refuses them all.
func decodeFileStatements(raw json.RawMessage) ([]fileStatement, bool) {
	var statements []fileStatement
	if json.Unmarshal(raw, &statements) != nil || len(statements) == 0 || len(statements) > maxFileStatements {
		return nil, false
	}
	sum := func(s fileStatement) bool {
		_, err := hex.DecodeString(s.SHA256)
		return len(s.SHA256) == 64 && err == nil
	}
	for _, s := range statements {
		if s.ID == "" || !segments(s.Directory) || !segments(s.Name) || strings.Contains(s.Name, "/") || s.Offset < 0 {
			return nil, false
		}
		switch s.Kind {
		case "write", "remove":
			if !sum(s) || (s.Kind == "write") != (s.ContentBase64 != "") || s.Offset != 0 || s.First {
				return nil, false
			}
		case "replace", "part":
			// D326: only in a Silo's own folder, with its bytes and their hash; a replace begins at the start.
			if !siloFolder(s.Directory) || !sum(s) || s.ContentBase64 == "" || (s.Kind == "replace" && (s.Offset != 0 || s.First)) {
				return nil, false
			}
		case "unlink", "commit":
			if !siloFolder(s.Directory) || s.ContentBase64 != "" || s.Offset != 0 || s.First {
				return nil, false
			}
		default:
			return nil, false
		}
	}
	return statements, true
}

// runFileStatements carries the statements out in order, emitting each one's outcome as a row,
// then done; or one error frame, after which nothing more is done.
func runFileStatements(ctx context.Context, store fileStore, statements []fileStatement, refusalOf func(error) protocol.Error, emit Emit) error {
	rows := make([]map[string]any, 0, len(statements))
	for _, s := range statements {
		if ctx.Err() != nil {
			return emit(protocol.NewError(protocol.Timeout, ""))
		}
		// D326: a Silo's folders are made before a file is begun in them.
		if s.Kind == "replace" || (s.Kind == "part" && s.First) {
			if refused := store.makeFolders(s.Directory); refused != nil {
				return emit(*refused)
			}
		}
		p, refused := store.path(s.Directory, s.Name)
		if refused != nil {
			return emit(*refused)
		}
		switch s.Kind {
		case "unlink":
			_, exists, err := store.size(p)
			if err != nil {
				return emit(refusalOf(err))
			}
			if !exists {
				rows = append(rows, map[string]any{"id": s.ID, "outcome": "gone"})
				continue
			}
			if err := store.remove(p); err != nil {
				return emit(refusalOf(err))
			}
			rows = append(rows, map[string]any{"id": s.ID, "outcome": "removed"})
			continue
		case "replace", "part":
			content, err := base64.StdEncoding.DecodeString(s.ContentBase64)
			if err != nil || len(content) > MaxPartBytes || sumHex(content) != s.SHA256 {
				return emit(protocol.NewError(protocol.Integrity, ""))
			}
			part := p + ".silo-part"
			if err := store.writeAt(part, s.Offset, s.Kind == "replace" || s.First, content); err != nil {
				return emit(refusalOf(err))
			}
			if s.Kind == "replace" {
				if err := store.renameOver(part, p); err != nil {
					return emit(refusalOf(err))
				}
			}
			rows = append(rows, map[string]any{"id": s.ID, "outcome": "written", "size": len(content), "sha256": s.SHA256})
			continue
		case "commit":
			n, exists, err := store.size(p + ".silo-part")
			if err != nil {
				return emit(refusalOf(err))
			}
			if !exists {
				e := protocol.NewError(protocol.SourceRefused, "")
				e.Reason = protocol.RefusedNotFound
				return emit(e)
			}
			if err := store.renameOver(p+".silo-part", p); err != nil {
				return emit(refusalOf(err))
			}
			rows = append(rows, map[string]any{"id": s.ID, "outcome": "written", "size": n})
			continue
		}
		if s.Kind == "remove" {
			held, exists, err := store.read(p, MaxWriteBytes)
			switch {
			case err != nil:
				return emit(refusalOf(err))
			case !exists:
				rows = append(rows, map[string]any{"id": s.ID, "outcome": "gone"})
			case sumHex(held) != s.SHA256:
				rows = append(rows, map[string]any{"id": s.ID, "outcome": "changed"})
			default:
				if err := store.remove(p); err != nil {
					return emit(refusalOf(err))
				}
				rows = append(rows, map[string]any{"id": s.ID, "outcome": "removed"})
			}
			continue
		}
		content, err := base64.StdEncoding.DecodeString(s.ContentBase64)
		if err != nil || len(content) > MaxWriteBytes || sumHex(content) != s.SHA256 {
			return emit(protocol.NewError(protocol.Integrity, ""))
		}
		w, createErr := store.create(p)
		if createErr != nil {
			// Something of that name is there already: this write retried, or another file left alone.
			held, exists, err := store.read(p, MaxWriteBytes)
			if err != nil || !exists {
				return emit(refusalOf(createErr))
			}
			outcome := "exists"
			if bytes.Equal(held, content) {
				outcome = "existed"
			}
			rows = append(rows, map[string]any{"id": s.ID, "outcome": outcome, "size": len(held), "sha256": sumHex(held)})
			continue
		}
		_, writeErr := w.Write(content)
		closeErr := w.Close()
		if writeErr != nil || closeErr != nil {
			if writeErr == nil {
				writeErr = closeErr
			}
			return emit(refusalOf(writeErr))
		}
		held, exists, err := store.read(p, MaxWriteBytes)
		if err != nil || !exists {
			return emit(protocol.NewError(protocol.SourceUnreachable, ""))
		}
		rows = append(rows, map[string]any{"id": s.ID, "outcome": "written", "size": len(held), "sha256": sumHex(held)})
	}
	if err := emit(protocol.NewRows(rows)); err != nil {
		return err
	}
	return emit(protocol.NewDone(len(rows), false))
}

// readBounded reads to the bound and one byte past it: a file over the bound is refused, never cut.
func readBounded(r io.Reader, max int64) ([]byte, error) {
	b, err := io.ReadAll(io.LimitReader(r, max+1))
	if err != nil {
		return nil, err
	}
	if int64(len(b)) > max {
		return nil, errTooLarge
	}
	return b, nil
}
