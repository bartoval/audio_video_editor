package api

import (
	"net/http"
	"time"
)

// health says the helper is running and what it offers (ADR 013).
func (s *server) health(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{
		"status":    "ok",
		"uptime":    time.Since(s.started).Seconds(),
		"timestamp": time.Now().UTC().Format(time.RFC3339Nano),
		// Whether POST /api/v1/stems can separate: the browser uses it when it is there
		"stems": s.cfg.Stems != nil,
	})
}
