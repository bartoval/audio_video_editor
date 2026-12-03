package api

import (
	"io"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/bartoval/audio_video_editor/server/internal/agent"
	"github.com/bartoval/audio_video_editor/server/internal/separation"
)

func newTestServer(t *testing.T) *httptest.Server {
	return newTestServerWith(t, fakeEngine{})
}

func newTestServerWith(t *testing.T, engine separation.Engine) *httptest.Server {
	t.Helper()
	srv := httptest.NewServer(New(Config{
		Stems:      separation.New(t.Context(), func() (separation.Engine, error) { return engine, nil }),
		Agent:      agent.New(filepath.Join(t.TempDir(), "agent-tools.json"), 2*time.Second),
		AgentToken: testAgentToken,
		Version:    "test",
	}))
	t.Cleanup(srv.Close)
	return srv
}

func call(t *testing.T, srv *httptest.Server, method, path, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequest(method, srv.URL+path, strings.NewReader(body))
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	data, _ := io.ReadAll(res.Body)
	return res.StatusCode, strings.TrimSpace(string(data))
}

func TestRouting(t *testing.T) {
	srv := newTestServer(t)
	// Projects live in the browser: the workspace, sync and media endpoints are gone
	for _, tc := range []struct {
		method, path string
		want         int
	}{
		{"POST", "/api/v1/health", http.StatusMethodNotAllowed},
		{"GET", "/api/v1/workspaces", http.StatusNotFound},
		{"PUT", "/api/v1/workspaces/x/state", http.StatusNotFound},
		{"POST", "/api/v1/workspaces/x/sync/audio/a", http.StatusNotFound},
		{"GET", "/api/v1/workspaces/x/events", http.StatusNotFound},
		{"POST", "/api/v1/workspaces/x/video/file", http.StatusNotFound},
		{"GET", "/api/v1/stems", http.StatusMethodNotAllowed},
	} {
		if got, _ := call(t, srv, tc.method, tc.path, ""); got != tc.want {
			t.Errorf("%s %s: status %d, want %d", tc.method, tc.path, got, tc.want)
		}
	}
	if status, _ := call(t, srv, "GET", "/api/v1/health", ""); status != http.StatusOK {
		t.Errorf("health: status %d, want 200", status)
	}
}
