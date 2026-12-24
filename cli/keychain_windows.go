//go:build windows

// Windows Credential Manager, through advapi32's CredWriteW, CredReadW and CredDeleteW from the standard library's
// syscall: a generic credential for each sign-in, named silo-cli:<Silo>#<organisation>, kept for this user on this
// computer.

package main

import (
	"errors"
	"syscall"
	"unsafe"
)

var (
	advapi32        = syscall.NewLazyDLL("advapi32.dll")
	procCredWriteW  = advapi32.NewProc("CredWriteW")
	procCredReadW   = advapi32.NewProc("CredReadW")
	procCredDeleteW = advapi32.NewProc("CredDeleteW")
	procCredFree    = advapi32.NewProc("CredFree")
)

const (
	credTypeGeneric         = 1
	credPersistLocalMachine = 2
	errorNotFound           = syscall.Errno(1168)
)

// credentialW is CREDENTIALW.
type credentialW struct {
	Flags              uint32
	Type               uint32
	TargetName         *uint16
	Comment            *uint16
	LastWritten        syscall.Filetime
	CredentialBlobSize uint32
	CredentialBlob     *byte
	Persist            uint32
	AttributeCount     uint32
	Attributes         uintptr
	TargetAlias        *uint16
	UserName           *uint16
}

type credentialManager struct{ service string }

func platformStore(service string) secretStore {
	if err := advapi32.Load(); err != nil {
		return nil
	}
	return credentialManager{service}
}

func (credentialManager) label() string { return "Windows Credential Manager" }

func (m credentialManager) target(account string) (*uint16, error) {
	return syscall.UTF16PtrFromString(m.service + ":" + account)
}

func (m credentialManager) get(account string) (string, bool, error) {
	target, err := m.target(account)
	if err != nil {
		return "", false, err
	}
	var found *credentialW
	r, _, callErr := procCredReadW.Call(uintptr(unsafe.Pointer(target)), credTypeGeneric, 0, uintptr(unsafe.Pointer(&found)))
	if r == 0 {
		if errors.Is(callErr, errorNotFound) {
			return "", false, nil
		}
		return "", false, callErr
	}
	defer procCredFree.Call(uintptr(unsafe.Pointer(found)))
	blob := unsafe.Slice(found.CredentialBlob, found.CredentialBlobSize)
	return string(blob), true, nil
}

func (m credentialManager) set(account, secret string) error {
	target, err := m.target(account)
	if err != nil {
		return err
	}
	user, err := syscall.UTF16PtrFromString("Silo CLI")
	if err != nil {
		return err
	}
	blob := []byte(secret)
	if len(blob) == 0 {
		return errors.New("nothing to keep")
	}
	cred := credentialW{
		Type: credTypeGeneric, TargetName: target, CredentialBlobSize: uint32(len(blob)), CredentialBlob: &blob[0],
		Persist: credPersistLocalMachine, UserName: user,
	}
	if r, _, callErr := procCredWriteW.Call(uintptr(unsafe.Pointer(&cred)), 0); r == 0 {
		return callErr
	}
	return nil
}

func (m credentialManager) remove(account string) error {
	target, err := m.target(account)
	if err != nil {
		return err
	}
	if r, _, callErr := procCredDeleteW.Call(uintptr(unsafe.Pointer(target)), credTypeGeneric, 0); r == 0 && !errors.Is(callErr, errorNotFound) {
		return callErr
	}
	return nil
}
