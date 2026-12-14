//go:build !windows

package browser

import (
	"io"
	"os"
	"os/exec"
	"syscall"
	"time"
)

// supported says whether this platform runs a browser session: the pipe is the browser's
// descriptors 3 and 4, which Go passes on Linux and macOS.
const supported = true

// process is the browser and every process it started (its own process group).
type process struct {
	cmd    *exec.Cmd
	exited chan struct{}
}

// launch starts the browser with its pipe: commands to its descriptor 3, answers from its 4.
func launch(executable string, args, env []string) (*process, io.WriteCloser, io.ReadCloser, error) {
	commandsIn, commands, err := os.Pipe()
	if err != nil {
		return nil, nil, nil, err
	}
	answers, answersOut, err := os.Pipe()
	if err != nil {
		commandsIn.Close()
		commands.Close()
		return nil, nil, nil, err
	}
	cmd := exec.Command(executable, args...)
	cmd.Env = env
	cmd.Stdin, cmd.Stdout, cmd.Stderr = nil, nil, nil
	cmd.ExtraFiles = []*os.File{commandsIn, answersOut}
	// Its own process group, so its renderers and helpers end with it.
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	if err := cmd.Start(); err != nil {
		commandsIn.Close()
		commands.Close()
		answers.Close()
		answersOut.Close()
		return nil, nil, nil, err
	}
	commandsIn.Close()
	answersOut.Close()
	p := &process{cmd: cmd, exited: make(chan struct{})}
	go func() {
		_ = cmd.Wait()
		close(p.exited)
	}()
	return p, commands, answers, nil
}

// end waits for the browser to exit after it was asked to close, then ends its process group.
func (p *process) end(grace time.Duration) {
	select {
	case <-p.exited:
	case <-time.After(grace):
	}
	// Whatever is left of the group (a helper the browser did not wait for) goes too.
	_ = syscall.Kill(-p.cmd.Process.Pid, syscall.SIGKILL)
	select {
	case <-p.exited:
	case <-time.After(5 * time.Second):
	}
}
