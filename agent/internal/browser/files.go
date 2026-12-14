package browser

// Files a run puts and takes (D327, limit 3), only within the run's own profile, which is removed
// with it:
//
//   - An upload (a write's only, on its grant) is written under uploads/, in a folder of its own,
//     and given to the page's file field as a person's choice of it is.
//   - A download (a read's only) is let through while its step waits for it, into downloads/,
//     named by the browser, and refused at every other moment (the browser's downloads are denied
//     unless a step is waiting). Over its step's bound it is cancelled. Its requests are checked as
//     every other is: only the run's origins, and a read's only GETs.

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"time"
)

type downloadState struct {
	dir      string
	waiting  bool
	limit    int64
	guid     string
	name     string
	state    string // inProgress, completed, canceled
	tooLarge bool
}

// startDownloads lets the next download through, into the run's own folder, within limit bytes.
func (s *Session) startDownloads(ctx context.Context, limit int64) error {
	if err := os.MkdirAll(s.downloads.dir, 0o700); err != nil {
		return err
	}
	s.mu.Lock()
	s.downloads = downloadState{dir: s.downloads.dir, waiting: true, limit: limit}
	s.mu.Unlock()
	return s.c.call(ctx, "", "Browser.setDownloadBehavior", map[string]any{"behavior": "allowAndName", "downloadPath": s.downloads.dir, "eventsEnabled": true}, nil)
}

// stopDownloads refuses downloads again.
func (s *Session) stopDownloads() {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	s.mu.Lock()
	s.downloads.waiting = false
	s.mu.Unlock()
	_ = s.c.call(ctx, "", "Browser.setDownloadBehavior", map[string]any{"behavior": "deny", "eventsEnabled": true}, nil)
}

func (s *Session) onDownload(ev event) {
	var p struct {
		GUID              string `json:"guid"`
		SuggestedFilename string `json:"suggestedFilename"`
		ReceivedBytes     int64  `json:"receivedBytes"`
		State             string `json:"state"`
	}
	if json.Unmarshal(ev.Params, &p) != nil || p.GUID == "" {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	d := &s.downloads
	cancelIt := func() {
		go func() {
			ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
			defer cancel()
			_ = s.c.call(ctx, "", "Browser.cancelDownload", map[string]any{"guid": p.GUID}, nil)
		}()
	}
	if ev.Method == "Browser.downloadWillBegin" {
		// One download a step, and only while one waits.
		if !d.waiting || d.guid != "" {
			cancelIt()
			return
		}
		d.guid, d.name, d.state = p.GUID, filepath.Base(p.SuggestedFilename), "inProgress"
		s.signal()
		return
	}
	if p.GUID != d.guid {
		return
	}
	if p.ReceivedBytes > d.limit && p.State != "canceled" {
		d.tooLarge = true
		cancelIt()
	}
	if p.State != "" {
		d.state = p.State
	}
	s.signal()
}

// awaitDownload waits for the step's download to finish: its bytes and the name it was given.
func (s *Session) awaitDownload(ctx context.Context) ([]byte, string, string) {
	for {
		s.mu.Lock()
		d := s.downloads
		wake := s.wake
		s.mu.Unlock()
		switch {
		case d.tooLarge:
			return nil, "", ReasonTooLarge
		case d.state == "canceled":
			return nil, "", ReasonNoDownload
		case d.state == "completed":
			path := filepath.Join(d.dir, d.guid)
			info, err := os.Stat(path)
			if err != nil || info.Size() > d.limit {
				return nil, "", ReasonNoDownload
			}
			b, err := os.ReadFile(path)
			_ = os.Remove(path)
			if err != nil {
				return nil, "", ReasonNoDownload
			}
			return b, d.name, ""
		}
		select {
		case <-wake:
		case <-time.After(100 * time.Millisecond):
		case <-ctx.Done():
			return nil, "", ReasonNoDownload
		}
	}
}

// uploadFile writes a write's file into a folder of its own in the run's profile.
func (s *Session) uploadFile(name string, content []byte) (string, error) {
	if name != filepath.Base(name) || name == "." || name == ".." {
		return "", errors.New("a file's name is a name")
	}
	dir, err := os.MkdirTemp(filepath.Join(s.profile), "upload-")
	if err != nil {
		return "", err
	}
	path := filepath.Join(dir, name)
	if err := os.WriteFile(path, content, 0o600); err != nil {
		return "", err
	}
	return path, nil
}
