// Package private keeps the agent's own files readable by the agent alone (spec 10.7, 10.8): its
// private key, its sealing keys, the grant key, the spool's key and segments, update binaries,
// and the configuration that may hold logins.
//
// On Linux and macOS that is the file mode: 0600 for a file, 0700 for a directory, and a
// configuration others may read is refused. Windows ignores those bits, so there a file or
// directory gets a protected access list (no inherited entries) granting full control to the
// account the agent runs as, SYSTEM and Administrators, and nobody else; a directory's entries
// are inherited by what is made in it, so a file is never readable by others even for the moment
// before its own list is set. A configuration whose list lets anyone else read it is refused.
package private

import "errors"

// ErrReadableByOthers is a file others may read.
var ErrReadableByOthers = errors.New("may be read by others")
