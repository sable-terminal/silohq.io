//go:build windows

package main

// The agent as a Windows service. `silo-agent service install -config FILE`, run once by an
// administrator after enrolling, registers the service SiloAgent: it starts with the machine
// (delayed, once the network is up), runs `silo-agent run -config FILE` as its own virtual
// account (NT SERVICE\SiloAgent, which has no password and no rights beyond what is granted it),
// and is restarted by the service manager when it fails. The configuration, the state directory
// (the agent's key, sealing keys, spool and updates) and the login files the configuration names
// are restricted to that account, SYSTEM and Administrators (internal/private). Its log goes to
// the Windows event log, source SiloAgent, one event per line: errors, warnings and information.
// `silo-agent service uninstall` stops and removes it.

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"golang.org/x/sys/windows"
	"golang.org/x/sys/windows/svc"
	"golang.org/x/sys/windows/svc/eventlog"
	"golang.org/x/sys/windows/svc/mgr"

	"silohq.io/agent/internal/config"
	"silohq.io/agent/internal/private"
)

const (
	serviceName    = "SiloAgent"
	serviceAccount = private.ServiceAccount
)

// serviceMain runs the service when the service manager started this process.
func serviceMain() (bool, int) {
	isService, err := svc.IsWindowsService()
	if err != nil || !isService {
		return false, 0
	}
	events, err := eventlog.Open(serviceName)
	if err != nil {
		return true, 1
	}
	defer events.Close()
	out := &eventWriter{log: events}
	childOutput = out
	logger := slog.New(slog.NewJSONHandler(out, &slog.HandlerOptions{Level: slog.LevelInfo}))
	if err := svc.Run(serviceName, &agentService{logger: logger, args: os.Args[1:]}); err != nil {
		logger.Error(err.Error(), "event", "agent.service_failed")
		return true, 1
	}
	return true, 0
}

type agentService struct {
	logger *slog.Logger
	args   []string
}

// Execute runs the agent until it ends or the service manager asks it to stop. A failure ends
// the service with an error, so the service manager's recovery restarts it.
func (s *agentService) Execute(_ []string, requests <-chan svc.ChangeRequest, status chan<- svc.Status) (bool, uint32) {
	status <- svc.Status{State: svc.StartPending}
	if len(s.args) == 0 || s.args[0] != "run" {
		s.logger.Error("the service runs `silo-agent run -config FILE`; reinstall it", "event", "agent.service_misconfigured")
		return false, 1
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	done := make(chan error, 1)
	go func() { done <- run(ctx, s.logger, s.args[1:]) }()
	status <- svc.Status{State: svc.Running, Accepts: svc.AcceptStop | svc.AcceptShutdown}
	ended := func(err error) (bool, uint32) {
		if err != nil && !errors.Is(err, context.Canceled) {
			s.logger.Error(err.Error(), "event", "agent.failed")
			return false, 1
		}
		return false, 0
	}
	for {
		select {
		case err := <-done:
			return ended(err)
		case r := <-requests:
			switch r.Cmd {
			case svc.Interrogate:
				status <- r.CurrentStatus
			case svc.Stop, svc.Shutdown:
				// The launcher asks the agent to stop and waits for it (at most 30 seconds).
				status <- svc.Status{State: svc.StopPending, WaitHint: 35_000}
				cancel()
				return ended(<-done)
			}
		}
	}
}

// eventWriter writes each line of the agent's JSON log as an event, at the line's level.
type eventWriter struct {
	mu      sync.Mutex
	log     *eventlog.Log
	pending []byte
}

func (w *eventWriter) Write(p []byte) (int, error) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.pending = append(w.pending, p...)
	for {
		i := bytes.IndexByte(w.pending, '\n')
		if i < 0 {
			break
		}
		line := string(bytes.TrimSpace(w.pending[:i]))
		w.pending = w.pending[i+1:]
		if line == "" {
			continue
		}
		switch {
		case bytes.Contains([]byte(line), []byte(`"level":"ERROR"`)):
			_ = w.log.Error(3, line)
		case bytes.Contains([]byte(line), []byte(`"level":"WARN"`)):
			_ = w.log.Warning(2, line)
		default:
			_ = w.log.Info(1, line)
		}
	}
	return len(p), nil
}

func service(logger *slog.Logger, args []string) error {
	if len(args) == 0 {
		return errors.New("usage: silo-agent service install -config FILE | service uninstall")
	}
	switch args[0] {
	case "install":
		flags := flag.NewFlagSet("service install", flag.ExitOnError)
		path := flags.String("config", "", "configuration file (an absolute path is kept)")
		start := flags.Bool("start", true, "start the service once installed")
		_ = flags.Parse(args[1:])
		if *path == "" {
			return errors.New("name the configuration: silo-agent service install -config FILE")
		}
		abs, err := filepath.Abs(*path)
		if err != nil {
			return err
		}
		return install(logger, abs, *start)
	case "uninstall":
		return uninstall(logger)
	default:
		return fmt.Errorf("unknown service command %q: install or uninstall", args[0])
	}
}

func install(logger *slog.Logger, configPath string, start bool) error {
	exe, err := os.Executable()
	if err != nil {
		return err
	}
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("cannot reach the service manager (run this as an administrator): %w", err)
	}
	defer m.Disconnect()
	if existing, err := m.OpenService(serviceName); err == nil {
		existing.Close()
		return fmt.Errorf("the service %s is installed already: `silo-agent service uninstall` first", serviceName)
	}
	s, err := m.CreateService(serviceName, exe, mgr.Config{
		DisplayName:      "Silo Agent",
		Description:      "Connects this network's systems to Silo over one outbound TLS connection.",
		StartType:        mgr.StartAutomatic,
		DelayedAutoStart: true,
		ServiceStartName: serviceAccount,
	}, "run", "-config", configPath)
	if err != nil {
		return fmt.Errorf("cannot create the service: %w", err)
	}
	defer s.Close()
	undo := func(cause error) error {
		_ = s.Delete()
		return cause
	}
	// The service's account, made with the service, is the one that may read the configuration and use the state.
	if err := private.Grant(configPath, serviceAccount); err != nil {
		return undo(err)
	}
	c, err := config.Load(configPath)
	if err != nil {
		return undo(err)
	}
	if _, err := os.Stat(filepath.Join(c.StateDir, "agent.key")); err != nil {
		return undo(fmt.Errorf("enrol first (silo-agent enrol -config %s -token ...): no identity in %s", configPath, c.StateDir))
	}
	secret := []string{c.StateDir}
	for _, conn := range c.Connections {
		for _, f := range []string{conn.DSNFile, conn.ReplicationDSNFile} {
			if f != "" {
				secret = append(secret, f)
			}
		}
	}
	for _, p := range secret {
		if err := private.Grant(p, serviceAccount); err != nil {
			return undo(err)
		}
	}
	// Restarted on failure: after 10 seconds, then 30, then a minute; the count resets daily.
	if err := s.SetRecoveryActions([]mgr.RecoveryAction{
		{Type: mgr.ServiceRestart, Delay: 10 * time.Second},
		{Type: mgr.ServiceRestart, Delay: 30 * time.Second},
		{Type: mgr.ServiceRestart, Delay: time.Minute},
	}, uint32((24 * time.Hour).Seconds())); err != nil {
		return undo(fmt.Errorf("cannot set the service's recovery: %w", err))
	}
	if err := s.SetRecoveryActionsOnNonCrashFailures(true); err != nil {
		return undo(fmt.Errorf("cannot set the service's recovery: %w", err))
	}
	if err := eventlog.InstallAsEventCreate(serviceName, eventlog.Error|eventlog.Warning|eventlog.Info); err != nil && !alreadyExists(err) {
		return undo(fmt.Errorf("cannot register the event log source: %w", err))
	}
	logger.Info("service installed", "event", "agent.service_installed", "service", serviceName, "account", serviceAccount, "config", configPath)
	if !start {
		return nil
	}
	if err := s.Start(); err != nil {
		return fmt.Errorf("installed, but it did not start (see the event log, source %s): %w", serviceName, err)
	}
	logger.Info("service started", "event", "agent.service_started", "service", serviceName)
	return nil
}

// alreadyExists: the event log source is registered already (a reinstall).
func alreadyExists(err error) bool {
	return errors.Is(err, windows.ERROR_ALREADY_EXISTS) || strings.Contains(err.Error(), "already exists")
}

func uninstall(logger *slog.Logger) error {
	m, err := mgr.Connect()
	if err != nil {
		return fmt.Errorf("cannot reach the service manager (run this as an administrator): %w", err)
	}
	defer m.Disconnect()
	s, err := m.OpenService(serviceName)
	if err != nil {
		return fmt.Errorf("the service %s is not installed", serviceName)
	}
	defer s.Close()
	if st, err := s.Query(); err == nil && st.State != svc.Stopped {
		if _, err := s.Control(svc.Stop); err == nil {
			for deadline := time.Now().Add(time.Minute); time.Now().Before(deadline); time.Sleep(500 * time.Millisecond) {
				if st, err := s.Query(); err != nil || st.State == svc.Stopped {
					break
				}
			}
		}
	}
	if err := s.Delete(); err != nil {
		return fmt.Errorf("cannot remove the service: %w", err)
	}
	_ = eventlog.Remove(serviceName)
	logger.Info("service removed", "event", "agent.service_removed", "service", serviceName)
	return nil
}
