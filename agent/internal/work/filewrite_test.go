package work

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"silohq.io/agent/internal/grant"
	"silohq.io/agent/internal/protocol"
)

// fileWriter is a file share whose owner lets files be written beneath out/, with grants checked.
func fileWriter(t *testing.T) (*Files, *httpSigner, string) {
	t.Helper()
	root := t.TempDir()
	for _, dir := range []string{"out", "in"} {
		if err := os.MkdirAll(filepath.Join(root, dir), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	signer := newHTTPSigner(t)
	verifier, err := grant.NewVerifier(signer.pem, httpOrg)
	if err != nil {
		t.Fatal(err)
	}
	files := NewFiles([]string{root})
	files.WriteRoots([]string{filepath.Join(root, "out")})
	files.Grants = verifier
	return files, signer, root
}

func fileWriteStmt(id, directory, name string, content []byte) fileStatement {
	sum := sha256.Sum256(content)
	return fileStatement{ID: id, Kind: "write", Directory: directory, Name: name, ContentBase64: base64.StdEncoding.EncodeToString(content), SHA256: hex.EncodeToString(sum[:])}
}

func fileRemoveStmt(id, directory, name string, content []byte) fileStatement {
	sum := sha256.Sum256(content)
	return fileStatement{ID: id, Kind: "remove", Directory: directory, Name: name, SHA256: hex.EncodeToString(sum[:])}
}

// signed is the work payload with a grant for exactly its statements, as actions signs it.
func signed(signer *httpSigner, root string, statements ...fileStatement) filesWriteWork {
	raw, _ := json.Marshal(statements)
	return filesWriteWork{ConnectionID: httpConnection, Root: root, Statements: raw, Grant: signer.signFor(raw, len(statements))}
}

func outcomes(t *testing.T, out []map[string]any) []string {
	t.Helper()
	if len(out) == 0 || out[len(out)-1]["type"] != "done" {
		t.Fatalf("not done: %v", out)
	}
	var got []string
	for _, frame := range out {
		if frame["type"] != "rows" {
			continue
		}
		for _, row := range frame["rows"].([]any) {
			got = append(got, row.(map[string]any)["outcome"].(string))
		}
	}
	return got
}

func TestFilesWriteWholeNeverOverAnotherAndReadBack(t *testing.T) {
	files, signer, root := fileWriter(t)
	content := []byte("order_id,customer\r\nO-9,Brill\r\n")
	out := frames(t, files.Write, signed(signer, root, fileWriteStmt("w", "out", "orders-1.csv", content)))
	if got := outcomes(t, out); len(got) != 1 || got[0] != "written" {
		t.Fatalf("outcomes %v", got)
	}
	row := out[0]["rows"].([]any)[0].(map[string]any)
	sum := sha256.Sum256(content)
	if row["sha256"] != hex.EncodeToString(sum[:]) || row["size"] != float64(len(content)) {
		t.Fatalf("read back as %v", row)
	}
	if held, _ := os.ReadFile(filepath.Join(root, "out", "orders-1.csv")); string(held) != string(content) {
		t.Fatalf("held %q", held)
	}
	// The same bytes again are this write, retried; other bytes leave the file as it is.
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, fileWriteStmt("w", "out", "orders-1.csv", content)))); got[0] != "existed" {
		t.Fatalf("retry %v", got)
	}
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, fileWriteStmt("w", "out", "orders-1.csv", []byte("other"))))); got[0] != "exists" {
		t.Fatalf("other bytes %v", got)
	}
	if held, _ := os.ReadFile(filepath.Join(root, "out", "orders-1.csv")); string(held) != string(content) {
		t.Fatal("a file was written over")
	}
}

func TestFilesRemovedOnlyWhileUnchanged(t *testing.T) {
	files, signer, root := fileWriter(t)
	content := []byte("a\r\n")
	frames(t, files.Write, signed(signer, root, fileWriteStmt("w", "out", "f.csv", content)))
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, fileRemoveStmt("r0", "out", "f.csv", content)))); got[0] != "removed" {
		t.Fatalf("remove %v", got)
	}
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, fileRemoveStmt("r0", "out", "f.csv", content)))); got[0] != "gone" {
		t.Fatalf("again %v", got)
	}
	if err := os.WriteFile(filepath.Join(root, "out", "g.csv"), []byte("edited"), 0o640); err != nil {
		t.Fatal(err)
	}
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, fileRemoveStmt("r0", "out", "g.csv", content)))); got[0] != "changed" {
		t.Fatalf("changed %v", got)
	}
	if _, err := os.Stat(filepath.Join(root, "out", "g.csv")); err != nil {
		t.Fatal("a changed file was removed")
	}
}

func TestFilesWrittenOnlyOnAGrantAndBeneathAWriteRoot(t *testing.T) {
	files, signer, root := fileWriter(t)
	content := []byte("x")
	// Readable, but not a root files may be written beneath.
	if out := frames(t, files.Write, signed(signer, root, fileWriteStmt("w", "in", "x.csv", content))); out[0]["category"] != protocol.TargetRefused {
		t.Fatalf("outside the write roots: %v", out)
	}
	// No grant, or a grant for other statements.
	work := signed(signer, root, fileWriteStmt("w", "out", "x.csv", content))
	work.Grant = nil
	if out := frames(t, files.Write, work); out[0]["category"] != protocol.GrantRefused {
		t.Fatalf("unsigned: %v", out)
	}
	other := signed(signer, root, fileWriteStmt("w", "out", "y.csv", content))
	work = signed(signer, root, fileWriteStmt("w", "out", "x.csv", content))
	work.Grant = other.Grant
	if out := frames(t, files.Write, work); out[0]["category"] != protocol.GrantRefused {
		t.Fatalf("another grant: %v", out)
	}
	// A statement whose bytes do not match its own hash.
	bad := fileWriteStmt("w", "out", "z.csv", content)
	bad.SHA256 = fileRemoveStmt("x", "out", "z.csv", []byte("y")).SHA256
	if out := frames(t, files.Write, signed(signer, root, bad)); out[0]["category"] != protocol.Integrity {
		t.Fatalf("hash mismatch: %v", out)
	}
	if _, err := os.Stat(filepath.Join(root, "out", "x.csv")); err == nil {
		t.Fatal("written without its grant")
	}
}

func TestFilesNeverWriteOrRemoveThroughALink(t *testing.T) {
	files, signer, root := fileWriter(t)
	target := filepath.Join(root, "in", "precious.csv")
	if err := os.WriteFile(target, []byte("keep"), 0o640); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(target, filepath.Join(root, "out", "link.csv")); err != nil {
		t.Skip("links unavailable")
	}
	out := frames(t, files.Write, signed(signer, root, fileWriteStmt("w", "out", "link.csv", []byte("over"))))
	if out[0]["type"] != "error" {
		t.Fatalf("written through a link: %v", out)
	}
	frames(t, files.Write, signed(signer, root, fileRemoveStmt("r0", "out", "link.csv", []byte("keep"))))
	if held, _ := os.ReadFile(target); string(held) != "keep" {
		t.Fatal("the file a link names was changed")
	}
}

// D326: a Silo's own folder on a file share.
func siloStmt(id, kind, directory, name string, content []byte, offset int64, first bool) fileStatement {
	s := fileStatement{ID: id, Kind: kind, Directory: directory, Name: name, Offset: offset, First: first}
	if content != nil {
		sum := sha256.Sum256(content)
		s.ContentBase64 = base64.StdEncoding.EncodeToString(content)
		s.SHA256 = hex.EncodeToString(sum[:])
	}
	return s
}

func TestASilosFileIsReplacedWholeInItsOwnFolderMadeWhereMissing(t *testing.T) {
	files, signer, root := fileWriter(t)
	dir := "out/copies/silo_0000000000aa"
	first := []byte("first version")
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, siloStmt("a", "replace", dir, "files~one", first, 0, false)))); got[0] != "written" {
		t.Fatalf("replace %v", got)
	}
	held := filepath.Join(root, "out", "copies", "silo_0000000000aa", "files~one")
	if b, _ := os.ReadFile(held); string(b) != string(first) {
		t.Fatalf("held %q", b)
	}
	// Written over, whatever was there; nothing half written left beside it.
	second := []byte("second, longer version")
	frames(t, files.Write, signed(signer, root, siloStmt("b", "replace", dir, "files~one", second, 0, false)))
	if b, _ := os.ReadFile(held); string(b) != string(second) {
		t.Fatalf("written over as %q", b)
	}
	if _, err := os.Stat(held + ".silo-part"); err == nil {
		t.Fatal("a part was left beside the file")
	}
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, siloStmt("c", "unlink", dir, "files~one", nil, 0, false)))); got[0] != "removed" {
		t.Fatalf("unlink %v", got)
	}
	if got := outcomes(t, frames(t, files.Write, signed(signer, root, siloStmt("c", "unlink", dir, "files~one", nil, 0, false)))); got[0] != "gone" {
		t.Fatalf("unlink again %v", got)
	}
}

func TestASilosLargeFileIsWrittenInPartsThenPutInPlace(t *testing.T) {
	files, signer, root := fileWriter(t)
	dir := "out/silo_0000000000bb"
	whole := make([]byte, 5*1024*1024+3)
	for i := range whole {
		whole[i] = byte(i % 251)
	}
	part := 2 << 20
	for i, at := 0, 0; at < len(whole); i, at = i+1, at+part {
		end := min(at+part, len(whole))
		st := siloStmt("p", "part", dir, "big", whole[at:end], int64(at), at == 0)
		if got := outcomes(t, frames(t, files.Write, signed(signer, root, st))); got[0] != "written" {
			t.Fatalf("part %d %v", i, got)
		}
	}
	held := filepath.Join(root, "out", "silo_0000000000bb", "big")
	if _, err := os.Stat(held); err == nil {
		t.Fatal("the file is in place before its parts are committed")
	}
	out := frames(t, files.Write, signed(signer, root, siloStmt("k", "commit", dir, "big", nil, 0, false)))
	if got := outcomes(t, out); got[0] != "written" || out[0]["rows"].([]any)[0].(map[string]any)["size"] != float64(len(whole)) {
		t.Fatalf("commit %v", out)
	}
	if b, _ := os.ReadFile(held); string(b) != string(whole) {
		t.Fatal("the parts do not make the file")
	}
	// A range of it, from its offset.
	read := frames(t, files.Read, protocol.FilesRead{FilesList: protocol.FilesList{ConnectionID: httpConnection, Root: root, Directory: dir}, Name: "big", MaxBytes: 1 << 20, Offset: 3_000_000, Length: 1_000})
	data, _ := base64.StdEncoding.DecodeString(read[0]["rows"].([]any)[0].(map[string]any)["data"].(string))
	if string(data) != string(whole[3_000_000:3_001_000]) {
		t.Fatal("the range read is not the file's")
	}
}

func TestASilosStatementsAreOnlyForItsOwnFolderAndBeneathAWriteRoot(t *testing.T) {
	files, signer, root := fileWriter(t)
	// Outside a Silo's folder: refused whole, as statements that are not well formed.
	out := frames(t, files.Write, signed(signer, root, siloStmt("x", "replace", "out", "orders.csv", []byte("x"), 0, false)))
	if out[0]["type"] != "error" || out[0]["category"] != string(protocol.Integrity) {
		t.Fatalf("outside a Silo's folder: %v", out)
	}
	// A Silo's folder outside every root files may be written beneath: refused, and nothing made.
	out = frames(t, files.Write, signed(signer, root, siloStmt("y", "replace", "in/silo_0000000000cc", "f", []byte("x"), 0, false)))
	if out[0]["type"] != "error" || out[0]["category"] != string(protocol.TargetRefused) {
		t.Fatalf("outside the write roots: %v", out)
	}
	if _, err := os.Stat(filepath.Join(root, "in", "silo_0000000000cc")); err == nil {
		t.Fatal("a folder was made outside the write roots")
	}
	// Without a grant for exactly these statements: nothing.
	raw, _ := json.Marshal([]fileStatement{siloStmt("z", "replace", "out/silo_0000000000dd", "f", []byte("x"), 0, false)})
	out = frames(t, files.Write, filesWriteWork{ConnectionID: httpConnection, Root: root, Statements: raw})
	if out[0]["category"] != string(protocol.GrantRefused) {
		t.Fatalf("unsigned: %v", out)
	}
}
