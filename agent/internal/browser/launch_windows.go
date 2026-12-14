//go:build windows

package browser

// The browser on Windows (D327, limit 6): its DevTools pipe is its C runtime's descriptors 3 and 4,
// as on Linux and macOS. Go does not pass a child descriptors past 2 on Windows, so the agent starts
// the browser itself with CreateProcess, giving it the two pipe handles in the C runtime's
// inheritance block (STARTUPINFO's reserved2: a count, a flag for each descriptor, then its
// handle), and letting it inherit those two handles and nothing else (the handle-list attribute).
// The browser runs in a job object that ends it, and every process it starts, when the run ends.
//
// Built and vetted for windows/amd64 here; like the rest of the agent's Windows code, it is to be
// run on a Windows host at commissioning.

import (
	"encoding/binary"
	"errors"
	"io"
	"os"
	"time"
	"unicode/utf16"
	"unsafe"

	"golang.org/x/sys/windows"
)

const supported = true

// The C runtime's flags for an inherited descriptor: open, and a pipe.
const (
	crtOpen = 0x01
	crtPipe = 0x08
)

// startupInfoEx is STARTUPINFOEXW with its reserved2 fields named (x/sys leaves them blank).
type startupInfoEx struct {
	cb            uint32
	reserved      *uint16
	desktop       *uint16
	title         *uint16
	x, y          uint32
	xSize, ySize  uint32
	xCount        uint32
	yCount        uint32
	fillAttribute uint32
	flags         uint32
	showWindow    uint16
	cbReserved2   uint16
	lpReserved2   *byte
	stdInput      windows.Handle
	stdOutput     windows.Handle
	stdErr        windows.Handle
	attributes    *windows.ProcThreadAttributeList
}

type process struct {
	process windows.Handle
	job     windows.Handle
	exited  chan struct{}
}

// inheritanceBlock is the C runtime's: descriptors 0 to 4, of which 3 (the browser reads its
// commands there) and 4 (it writes its answers there) are the pipe's.
func inheritanceBlock(commands, answers windows.Handle) []byte {
	const n = 5
	size := unsafe.Sizeof(uintptr(0))
	b := make([]byte, 4+n+n*int(size))
	binary.LittleEndian.PutUint32(b, n)
	handles := []windows.Handle{windows.InvalidHandle, windows.InvalidHandle, windows.InvalidHandle, commands, answers}
	for i, h := range handles {
		if i >= 3 {
			b[4+i] = crtOpen | crtPipe
		}
		at := 4 + n + i*int(size)
		if size == 8 {
			binary.LittleEndian.PutUint64(b[at:], uint64(h))
		} else {
			binary.LittleEndian.PutUint32(b[at:], uint32(h))
		}
	}
	return b
}

func envBlock(env []string) []uint16 {
	var block []uint16
	for _, kv := range env {
		block = append(block, utf16.Encode([]rune(kv))...)
		block = append(block, 0)
	}
	return append(block, 0)
}

// launch starts the browser with its pipe: commands to its descriptor 3, answers from its 4.
func launch(executable string, args, env []string) (*process, io.WriteCloser, io.ReadCloser, error) {
	inherit := windows.SecurityAttributes{Length: uint32(unsafe.Sizeof(windows.SecurityAttributes{})), InheritHandle: 1}
	var commandsIn, commands, answers, answersOut windows.Handle
	if err := windows.CreatePipe(&commandsIn, &commands, &inherit, 0); err != nil {
		return nil, nil, nil, err
	}
	if err := windows.CreatePipe(&answers, &answersOut, &inherit, 0); err != nil {
		windows.CloseHandle(commandsIn)
		windows.CloseHandle(commands)
		return nil, nil, nil, err
	}
	closeAll := func() {
		for _, h := range []windows.Handle{commandsIn, commands, answers, answersOut} {
			windows.CloseHandle(h)
		}
	}
	// The agent's own ends are not the browser's to inherit.
	if windows.SetHandleInformation(commands, windows.HANDLE_FLAG_INHERIT, 0) != nil || windows.SetHandleInformation(answers, windows.HANDLE_FLAG_INHERIT, 0) != nil {
		closeAll()
		return nil, nil, nil, errors.New("cannot keep the pipe's ends")
	}
	attributes, err := windows.NewProcThreadAttributeList(1)
	if err != nil {
		closeAll()
		return nil, nil, nil, err
	}
	defer attributes.Delete()
	inherited := []windows.Handle{commandsIn, answersOut}
	if err := attributes.Update(windows.PROC_THREAD_ATTRIBUTE_HANDLE_LIST, unsafe.Pointer(&inherited[0]), uintptr(len(inherited))*unsafe.Sizeof(inherited[0])); err != nil {
		closeAll()
		return nil, nil, nil, err
	}
	block := inheritanceBlock(commandsIn, answersOut)
	si := startupInfoEx{cbReserved2: uint16(len(block)), lpReserved2: &block[0], attributes: attributes.List()}
	si.cb = uint32(unsafe.Sizeof(si))
	exe, err := windows.UTF16PtrFromString(executable)
	if err != nil {
		closeAll()
		return nil, nil, nil, err
	}
	line, err := windows.UTF16PtrFromString(windows.ComposeCommandLine(append([]string{executable}, args...)))
	if err != nil {
		closeAll()
		return nil, nil, nil, err
	}
	environment := envBlock(env)
	var pi windows.ProcessInformation
	flags := uint32(windows.EXTENDED_STARTUPINFO_PRESENT | windows.CREATE_UNICODE_ENVIRONMENT | windows.CREATE_NO_WINDOW | windows.CREATE_SUSPENDED)
	if err := windows.CreateProcess(exe, line, nil, nil, true, flags, &environment[0], nil, (*windows.StartupInfo)(unsafe.Pointer(&si)), &pi); err != nil {
		closeAll()
		return nil, nil, nil, err
	}
	// A job that ends the browser and everything it starts when the agent lets it go.
	job, err := windows.CreateJobObject(nil, nil)
	if err == nil {
		limits := windows.JOBOBJECT_EXTENDED_LIMIT_INFORMATION{BasicLimitInformation: windows.JOBOBJECT_BASIC_LIMIT_INFORMATION{LimitFlags: windows.JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE}}
		if _, err = windows.SetInformationJobObject(job, windows.JobObjectExtendedLimitInformation, uintptr(unsafe.Pointer(&limits)), uint32(unsafe.Sizeof(limits))); err == nil {
			err = windows.AssignProcessToJobObject(job, pi.Process)
		}
	}
	if err != nil {
		windows.TerminateProcess(pi.Process, 1)
		windows.CloseHandle(pi.Thread)
		windows.CloseHandle(pi.Process)
		if job != 0 {
			windows.CloseHandle(job)
		}
		closeAll()
		return nil, nil, nil, err
	}
	windows.ResumeThread(pi.Thread)
	windows.CloseHandle(pi.Thread)
	windows.CloseHandle(commandsIn)
	windows.CloseHandle(answersOut)
	p := &process{process: pi.Process, job: job, exited: make(chan struct{})}
	go func() {
		_, _ = windows.WaitForSingleObject(pi.Process, windows.INFINITE)
		close(p.exited)
	}()
	return p, os.NewFile(uintptr(commands), "browser-commands"), os.NewFile(uintptr(answers), "browser-answers"), nil
}

// end waits for the browser to exit after it was asked to close, then ends its job (every process
// the browser started goes with it).
func (p *process) end(grace time.Duration) {
	select {
	case <-p.exited:
	case <-time.After(grace):
	}
	_ = windows.TerminateJobObject(p.job, 1)
	select {
	case <-p.exited:
	case <-time.After(5 * time.Second):
	}
	windows.CloseHandle(p.job)
	windows.CloseHandle(p.process)
}
