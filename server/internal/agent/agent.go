// Package agent relays an agent's tool calls to the browser tab that has the
// project open (ADR 009). The tab runs them on its project store, with the same
// commands as the UI, and posts the result back. The server keeps no project
// state: only the connected tab, the tools it offers and the calls waiting for
// an answer.
package agent

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"sync"
	"time"

	"github.com/bartoval/audio_video_editor/server/internal/events"
)

// ErrNoTab is returned when no tab lets an agent in.
var ErrNoTab = errors.New("no project is open with the agent allowed: open a project in Studio and turn on Agent in the status bar")

// ErrTimeout is returned when the tab does not answer in time.
var ErrTimeout = errors.New("the Studio tab did not answer in time")

// Tool is an MCP tool as the tab describes it.
type Tool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
}

// Project names the project open in the tab.
type Project struct {
	UUID  string `json:"uuid"`
	Title string `json:"title"`
}

// Result is what the tab answers to a call: a JSON result or an error.
type Result struct {
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
}

type tab struct {
	session string
	out     chan []byte
	project Project
}

// Bridge holds the connected tab and the calls waiting for it.
type Bridge struct {
	timeout   time.Duration
	toolsFile string

	mu      sync.Mutex
	tab     *tab
	tools   []Tool
	pending map[string]chan Result
}

// New returns a bridge. The tools last offered by a tab are kept in toolsFile,
// so an agent that connects before any tab still sees them.
func New(toolsFile string, timeout time.Duration) *Bridge {
	b := &Bridge{timeout: timeout, toolsFile: toolsFile, pending: map[string]chan Result{}}
	if data, err := os.ReadFile(toolsFile); err == nil {
		if err := json.Unmarshal(data, &b.tools); err != nil {
			slog.Warn("agent tools file unreadable", "file", toolsFile, "err", err)
		}
	}
	return b
}

// Connect makes the tab of a session the one agents reach (the last one that
// allowed the agent) and returns its messages and a function to disconnect.
func (b *Bridge) Connect(session string) (<-chan []byte, func()) {
	t := &tab{session: session, out: make(chan []byte, 16)}
	b.mu.Lock()
	b.tab = t
	b.mu.Unlock()
	return t.out, func() {
		b.mu.Lock()
		if b.tab == t {
			b.tab = nil
		}
		b.mu.Unlock()
	}
}

// Announce records the project a connected tab has open and the tools it
// offers. It fails for a session that is not connected.
func (b *Bridge) Announce(session string, project Project, tools []Tool) error {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.tab == nil || b.tab.session != session {
		return ErrNoTab
	}
	b.tab.project = project
	b.tools = tools
	if data, err := json.Marshal(tools); err == nil {
		if err := os.WriteFile(b.toolsFile, data, 0o644); err != nil {
			slog.Warn("agent tools not kept", "file", b.toolsFile, "err", err)
		}
	}
	return nil
}

// Tools returns the tools last offered by a tab, and the project open in the
// connected tab (ok false without one).
func (b *Bridge) Tools() (tools []Tool, project Project, ok bool) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.tab != nil {
		project, ok = b.tab.project, true
	}
	return b.tools, project, ok
}

// Call sends a tool call to the connected tab and waits for its result.
func (b *Bridge) Call(ctx context.Context, tool string, arguments json.RawMessage) (Result, error) {
	id, err := randomID()
	if err != nil {
		return Result{}, err
	}
	if len(arguments) == 0 {
		arguments = json.RawMessage("{}")
	}
	msg, err := events.Message("agent:request", map[string]any{"id": id, "tool": tool, "arguments": arguments})
	if err != nil {
		return Result{}, err
	}

	answer := make(chan Result, 1)
	b.mu.Lock()
	t := b.tab
	if t == nil {
		b.mu.Unlock()
		return Result{}, ErrNoTab
	}
	b.pending[id] = answer
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.pending, id)
		b.mu.Unlock()
	}()

	select {
	case t.out <- msg:
	default:
		return Result{}, fmt.Errorf("the Studio tab is busy: %w", ErrTimeout)
	}

	timer := time.NewTimer(b.timeout)
	defer timer.Stop()
	select {
	case res := <-answer:
		return res, nil
	case <-timer.C:
		return Result{}, ErrTimeout
	case <-ctx.Done():
		return Result{}, ctx.Err()
	}
}

// Answer delivers a tab's result to the call waiting for it. Ids are random and
// used once: false for an unknown or already answered call.
func (b *Bridge) Answer(id string, res Result) bool {
	b.mu.Lock()
	answer, ok := b.pending[id]
	delete(b.pending, id)
	b.mu.Unlock()
	if ok {
		answer <- res
	}
	return ok
}

func randomID() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}
