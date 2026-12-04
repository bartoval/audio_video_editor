// Command server is the Go backend of the studio.
package main

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"errors"
	"log/slog"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"syscall"
	"time"

	"github.com/bartoval/audio_video_editor/server/internal/agent"
	"github.com/bartoval/audio_video_editor/server/internal/api"
	"github.com/bartoval/audio_video_editor/server/internal/separation"
)

func main() {
	if err := run(); err != nil {
		slog.Error("server stopped", "err", err)
		os.Exit(1)
	}
}

func run() error {
	// Projects live in the browser: the server keeps only the agent's tools, in the user cache
	cache, err := os.UserCacheDir()
	if err != nil {
		return err
	}
	dir := filepath.Join(cache, "studio")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	cfg := api.Config{
		// An agent reaches the project open in Studio through MCP (ADR 009)
		Agent:      agent.New(filepath.Join(dir, "agent-tools.json"), 30*time.Second),
		AgentToken: agentToken(),
		Version:    "1",
	}
	openStems, err := stemsModel(ctx)
	if err != nil {
		return err
	}
	if openStems != nil {
		cfg.Stems = separation.New(ctx, openStems)
	}

	srv := &http.Server{
		Addr:              ":" + env("PORT", "8080"),
		Handler:           api.New(cfg),
		ReadHeaderTimeout: 10 * time.Second,
		IdleTimeout:       2 * time.Minute,
	}

	errc := make(chan error, 1)
	go func() {
		slog.Info("listening", "addr", srv.Addr)
		slog.Info("agent MCP endpoint (this machine only)",
			"url", "http://localhost:"+env("PORT", "8080")+"/mcp", "header", "Authorization: Bearer "+cfg.AgentToken)
		errc <- srv.ListenAndServe()
	}()

	select {
	case err := <-errc:
		return err
	case <-ctx.Done():
	}

	// SSE streams never end on their own: give requests a few seconds, then cut them.
	shutdownCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	if err := srv.Shutdown(shutdownCtx); err != nil && !errors.Is(err, context.DeadlineExceeded) {
		return err
	}
	return srv.Close()
}

func env(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

// agentToken is the token an MCP client sends: AGENT_TOKEN, or a new one at each
// start (logged with the endpoint).
func agentToken() string {
	if token := os.Getenv("AGENT_TOKEN"); token != "" {
		return token
	}
	buf := make([]byte, 24)
	if _, err := rand.Read(buf); err != nil {
		panic(err)
	}
	return hex.EncodeToString(buf)
}
