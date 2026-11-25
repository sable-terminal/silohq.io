//go:build windows

package private

import (
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

// Well-known accounts: SYSTEM and the Administrators group, as SDDL names them.
const (
	sddlSystem         = "SY"
	sddlAdministrators = "BA"
	sidSystem          = "S-1-5-18"
	sidAdministrators  = "S-1-5-32-544"
)

// ServiceAccount is the virtual account the agent's Windows service runs as: the agent, as far as
// its own files are concerned.
const ServiceAccount = `NT SERVICE\SiloAgent`

// The rights that read a file's contents: reading its data, generic read, generic all.
const readRights = 0x0001 | windows.GENERIC_READ | windows.GENERIC_ALL

// self is the account this process runs as: a person, or a service's virtual account.
func self() (*windows.SID, error) {
	user, err := windows.GetCurrentProcessToken().GetTokenUser()
	if err != nil {
		return nil, fmt.Errorf("cannot read the account the agent runs as: %w", err)
	}
	return user.User.Sid.Copy()
}

// protect sets a protected access list on path: full control for SYSTEM, Administrators and the
// account given (a SID's string form), inherited by what is made in a directory.
func protect(path string, dir bool, account string) error {
	inherit := ""
	if dir {
		inherit = "OICI"
	}
	sddl := fmt.Sprintf("D:P(A;%[1]s;FA;;;%[2]s)(A;%[1]s;FA;;;%[3]s)(A;%[1]s;FA;;;%[4]s)", inherit, sddlSystem, sddlAdministrators, account)
	sd, err := windows.SecurityDescriptorFromString(sddl)
	if err != nil {
		return fmt.Errorf("cannot make %s's access list: %w", path, err)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return fmt.Errorf("cannot make %s's access list: %w", path, err)
	}
	if err := windows.SetNamedSecurityInfo(path, windows.SE_FILE_OBJECT,
		windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION, nil, nil, dacl, nil); err != nil {
		return fmt.Errorf("cannot restrict %s to the agent: %w", path, err)
	}
	return nil
}

func protectSelf(path string, dir bool) error {
	me, err := self()
	if err != nil {
		return err
	}
	return protect(path, dir, me.String())
}

// MkdirAll makes dir (and its parents) and restricts it to the agent; what is made in it inherits that.
func MkdirAll(dir string) error {
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return err
	}
	return protectSelf(dir, true)
}

// WriteFile writes a file only the agent may read.
func WriteFile(path string, data []byte) error {
	if err := os.WriteFile(path, data, 0o600); err != nil {
		return err
	}
	return protectSelf(path, false)
}

// OpenFile opens a file; one it creates is restricted to the agent.
func OpenFile(path string, flag int, perm os.FileMode) (*os.File, error) {
	f, err := os.OpenFile(path, flag, perm)
	if err != nil || flag&os.O_CREATE == 0 {
		return f, err
	}
	if err := protectSelf(path, false); err != nil {
		_ = f.Close()
		return nil, err
	}
	return f, nil
}

// Check refuses a file whose access list lets anyone read it but its owner, the account the
// agent runs as, its service's account, SYSTEM and Administrators.
func Check(path string) error {
	sd, err := windows.GetNamedSecurityInfo(path, windows.SE_FILE_OBJECT, windows.OWNER_SECURITY_INFORMATION|windows.DACL_SECURITY_INFORMATION)
	if err != nil {
		return fmt.Errorf("cannot read %s's access list: %w", path, err)
	}
	dacl, _, err := sd.DACL()
	if err != nil {
		return fmt.Errorf("cannot read %s's access list: %w", path, err)
	}
	if dacl == nil {
		return fmt.Errorf("%w (it has no access list, so everyone may): %s", ErrReadableByOthers, remedy(path))
	}
	owner, _, err := sd.Owner()
	if err != nil {
		return fmt.Errorf("cannot read %s's owner: %w", path, err)
	}
	me, err := self()
	if err != nil {
		return err
	}
	system, _ := windows.StringToSid(sidSystem)
	admins, _ := windows.StringToSid(sidAdministrators)
	allowed := []*windows.SID{owner, me, system, admins}
	if service, _, _, err := windows.LookupSID("", ServiceAccount); err == nil {
		allowed = append(allowed, service)
	}
	for i := uint32(0); i < uint32(dacl.AceCount); i++ {
		var ace *windows.ACCESS_ALLOWED_ACE
		if err := windows.GetAce(dacl, i, &ace); err != nil {
			return fmt.Errorf("cannot read %s's access list: %w", path, err)
		}
		if ace.Header.AceType != windows.ACCESS_ALLOWED_ACE_TYPE || ace.Mask&readRights == 0 {
			continue
		}
		sid := (*windows.SID)(unsafe.Pointer(&ace.SidStart))
		if !contains(allowed, sid) {
			return fmt.Errorf("%w (%s may read it): %s", ErrReadableByOthers, nameOf(sid), remedy(path))
		}
	}
	return nil
}

func contains(list []*windows.SID, sid *windows.SID) bool {
	for _, s := range list {
		if s != nil && s.Equals(sid) {
			return true
		}
	}
	return false
}

func nameOf(sid *windows.SID) string {
	account, domain, _, err := sid.LookupAccount("")
	if err != nil {
		return sid.String()
	}
	if domain == "" {
		return account
	}
	return domain + `\` + account
}

func remedy(path string) string {
	return fmt.Sprintf(`make it readable by the agent's account, SYSTEM and Administrators alone (icacls "%s" /inheritance:r /grant:r SYSTEM:F Administrators:F)`, path)
}

// Grant restricts path, and everything beneath it when it is a directory, to SYSTEM,
// Administrators and the account named (a service's virtual account, NT SERVICE\SiloAgent), so a
// state directory an administrator enrolled is the service's to use and nobody else's.
func Grant(path, account string) error {
	sid, _, _, err := windows.LookupSID("", account)
	if err != nil {
		return fmt.Errorf("cannot find the account %s: %w", account, err)
	}
	return filepath.WalkDir(path, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		return protect(p, d.IsDir(), sid.String())
	})
}
