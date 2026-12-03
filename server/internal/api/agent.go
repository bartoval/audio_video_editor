package api

import (
	"crypto/subtle"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"time"

	"github.com/bartoval/audio_video_editor/server/internal/agent"
	"github.com/bartoval/audio_video_editor/server/internal/events"
)

// A comment line on the tab's stream this often keeps proxies from closing it while idle
const heartbeatInterval = 30 * time.Second

// The agent endpoints edit the open project: only this machine may reach them
// (ADR 009). A page served from elsewhere, through DNS rebinding, is refused by
// its Origin.
func localOnly(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		host, _, err := net.SplitHostPort(r.RemoteAddr)
		if ip := net.ParseIP(host); err != nil || ip == nil || !ip.IsLoopback() {
			http.Error(w, "only reachable from this machine", http.StatusForbidden)
			return
		}
		if origin := r.Header.Get("Origin"); origin != "" && !isLocalOrigin(origin) {
			http.Error(w, "origin not allowed", http.StatusForbidden)
			return
		}
		next.ServeHTTP(w, r)
	})
}

func isLocalOrigin(origin string) bool {
	u, err := url.Parse(origin)
	if err != nil {
		return false
	}
	switch u.Hostname() {
	case "localhost", "127.0.0.1", "::1":
		return true
	}
	return false
}

// withToken lets in only requests with "Authorization: Bearer <token>".
func withToken(token string, next http.Handler) http.Handler {
	want := []byte("Bearer " + token)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get("Authorization")), want) != 1 {
			w.Header().Set("WWW-Authenticate", "Bearer")
			http.Error(w, "missing or wrong agent token", http.StatusUnauthorized)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// agentEvents streams an agent's calls to the tab that allowed the agent.
func (s *server) agentEvents(w http.ResponseWriter, r *http.Request) {
	session := r.URL.Query().Get("session")
	if session == "" {
		http.Error(w, "session is required", http.StatusBadRequest)
		return
	}
	h := w.Header()
	h.Set("Content-Type", "text/event-stream")
	h.Set("Cache-Control", "no-cache")
	h.Set("X-Accel-Buffering", "no")
	// In development the frontend opens this stream on another (local) origin.
	h.Set("Access-Control-Allow-Origin", "*")
	h.Set("Cross-Origin-Resource-Policy", "cross-origin")

	calls, disconnect := s.cfg.Agent.Connect(session)
	defer disconnect()

	rc := http.NewResponseController(w)
	send := func(msg []byte) bool {
		if _, err := w.Write(msg); err != nil {
			return false
		}
		return rc.Flush() == nil
	}
	hello, _ := events.Message("connected", map[string]string{"session": session})
	if !send(hello) {
		return
	}
	heartbeat := time.NewTicker(heartbeatInterval)
	defer heartbeat.Stop()
	for {
		var msg []byte
		select {
		case <-r.Context().Done():
			return
		case msg = <-calls:
		case <-heartbeat.C:
			msg = []byte(": heartbeat\n\n")
		}
		if !send(msg) {
			return
		}
	}
}

// announceAgentSession records the project a tab has open and its tools.
func (s *server) announceAgentSession(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Project agent.Project `json:"project"`
		Tools   []agent.Tool  `json:"tools"`
	}
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 1<<20)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid body"})
		return
	}
	if err := s.cfg.Agent.Announce(r.PathValue("id"), body.Project, body.Tools); err != nil {
		if errors.Is(err, agent.ErrNoTab) {
			writeJSON(w, http.StatusConflict, map[string]string{"error": "the session's stream is not open"})
			return
		}
		writeError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}

// answerAgentCall delivers a tab's result to the agent call waiting for it.
func (s *server) answerAgentCall(w http.ResponseWriter, r *http.Request) {
	var res agent.Result
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 16<<20)).Decode(&res); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "Invalid body"})
		return
	}
	if !s.cfg.Agent.Answer(r.PathValue("id"), res) {
		http.NotFound(w, r)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{"status": "ok"})
}
