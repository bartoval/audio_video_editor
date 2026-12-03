// Package api implements the studio HTTP API under /api/v1.
package api

import (
	"encoding/json"
	"log/slog"
	"net/http"
	"time"

	"github.com/bartoval/audio_video_editor/server/internal/agent"
	"github.com/bartoval/audio_video_editor/server/internal/mcp"
	"github.com/bartoval/audio_video_editor/server/internal/separation"
)

// Config holds what the handlers need.
type Config struct {
	Stems *separation.Service // nil when no model is configured
	// Agent relays an agent's MCP calls to the Studio tab (ADR 009); nil disables it.
	Agent      *agent.Bridge
	AgentToken string
	Version    string
}

type server struct {
	cfg     Config
	started time.Time
}

// New returns the API handler.
func New(cfg Config) http.Handler {
	s := &server{cfg: cfg, started: time.Now()}
	mux := http.NewServeMux()

	mux.HandleFunc("GET /api/v1/health", s.health)

	// Stems of audio the browser sends: only from this machine (ADR 013)
	mux.Handle("POST /api/v1/stems", localOnly(http.HandlerFunc(s.separateStems)))

	if cfg.Agent != nil {
		mux.Handle("GET /api/v1/agent/events", localOnly(http.HandlerFunc(s.agentEvents)))
		mux.Handle("PUT /api/v1/agent/sessions/{id}", localOnly(http.HandlerFunc(s.announceAgentSession)))
		mux.Handle("POST /api/v1/agent/results/{id}", localOnly(http.HandlerFunc(s.answerAgentCall)))
		mux.Handle("/mcp", localOnly(withToken(cfg.AgentToken, mcp.New(cfg.Agent, cfg.Version))))
	}

	return mux
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	data, err := json.Marshal(v)
	if err != nil {
		writeError(w, err)
		return
	}
	writeRawJSON(w, status, data)
}

// writeRawJSON writes data that is already valid JSON.
func writeRawJSON(w http.ResponseWriter, status int, data []byte) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	if _, err := w.Write(data); err != nil {
		slog.Debug("write response", "err", err)
	}
}

// writeError answers an unexpected error with a {"error": {"code", "message"}} body.
func writeError(w http.ResponseWriter, err error) {
	slog.Error("request failed", "err", err)
	body, _ := json.Marshal(map[string]any{"error": map[string]string{"code": "INTERNAL_ERROR", "message": err.Error()}})
	writeRawJSON(w, http.StatusInternalServerError, body)
}
