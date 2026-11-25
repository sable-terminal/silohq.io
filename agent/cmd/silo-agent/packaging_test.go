package main

import (
	"os"
	"strings"
	"testing"
)

// The systemd unit keeps what the agent's guarantees rest on: its own user, the launcher as the
// service, restart on failure, locked memory for logins, no core dumps, a private state directory
// and no privileges to gain.
func TestTheSystemdUnitKeepsTheAgentsGuarantees(t *testing.T) {
	raw, err := os.ReadFile("../../packaging/silo-agent.service")
	if err != nil {
		t.Fatal(err)
	}
	unit := string(raw)
	for _, line := range []string{
		"User=silo-agent", "ExecStart=/usr/local/bin/silo-agent run -config /etc/silo-agent/agent.json", "Restart=on-failure",
		"LimitMEMLOCK=64M", "LimitCORE=0", "UMask=0077", "StateDirectory=silo-agent", "StateDirectoryMode=0700",
		"NoNewPrivileges=true", "CapabilityBoundingSet=", "ProtectSystem=strict", "WantedBy=multi-user.target",
	} {
		if !strings.Contains(unit, "\n"+line+"\n") {
			t.Errorf("the unit lacks %q", line)
		}
	}
}
