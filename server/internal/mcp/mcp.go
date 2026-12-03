// Package mcp serves the Model Context Protocol over Streamable HTTP, as far as
// Studio needs it (ADR 009): one POST endpoint, JSON-RPC 2.0, answered with
// application/json; initialize, ping, tools/list and tools/call. The tools are
// the ones the Studio tab offers, through the agent bridge.
package mcp

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/bartoval/audio_video_editor/server/internal/agent"
)

// Versions this server speaks, newest first.
var versions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

const instructions = `Studio is a video and audio editor running in the user's browser. These tools read and edit the project open there, with the same commands as its UI.
Start with get_project (rows, clips, markers; times in seconds) and list_library (the audio files a clip can play).
Every change is one step the user can undo, and nothing is saved: the user saves.
A command that cannot run returns {"ok": false, "error": "..."} saying why.`

// Toolbox is what the server offers as tools: the agent bridge.
type Toolbox interface {
	Tools() ([]agent.Tool, agent.Project, bool)
	Call(ctx context.Context, tool string, arguments json.RawMessage) (agent.Result, error)
}

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type response struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type content struct {
	Type string `json:"type"`
	Text string `json:"text"`
}

type callResult struct {
	Content []content `json:"content"`
	IsError bool      `json:"isError"`
}

// New returns the MCP endpoint handler.
func New(box Toolbox, version string) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			// No server-to-client stream: every answer comes with its request.
			w.Header().Set("Allow", http.MethodPost)
			http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
			return
		}
		var req request
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 4<<20)).Decode(&req); err != nil || req.Method == "" {
			write(w, response{JSONRPC: "2.0", ID: json.RawMessage("null"),
				Error: &rpcError{Code: -32700, Message: "a JSON-RPC request was expected"}})
			return
		}
		// Notifications (initialized, cancelled) need no answer.
		if len(req.ID) == 0 {
			w.WriteHeader(http.StatusAccepted)
			return
		}
		result, rpcErr := handle(r.Context(), box, version, req)
		write(w, response{JSONRPC: "2.0", ID: req.ID, Result: result, Error: rpcErr})
	})
}

func handle(ctx context.Context, box Toolbox, version string, req request) (any, *rpcError) {
	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		return map[string]any{
			"protocolVersion": negotiate(params.ProtocolVersion),
			"capabilities":    map[string]any{"tools": map[string]any{}},
			"serverInfo":      map[string]string{"name": "studio", "version": version},
			"instructions":    instructions,
		}, nil
	case "ping":
		return map[string]any{}, nil
	case "tools/list":
		tools, _, _ := box.Tools()
		if tools == nil {
			tools = []agent.Tool{}
		}
		return map[string]any{"tools": tools}, nil
	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil || params.Name == "" {
			return nil, &rpcError{Code: -32602, Message: "tools/call needs a tool name"}
		}
		res, err := box.Call(ctx, params.Name, params.Arguments)
		if err != nil {
			return textResult(err.Error(), true), nil
		}
		if res.Error != "" {
			return textResult(res.Error, true), nil
		}
		return textResult(string(res.Result), refused(res.Result)), nil
	default:
		return nil, &rpcError{Code: -32601, Message: "unknown method " + req.Method}
	}
}

// negotiate answers with the client's version when this server speaks it, else
// with the newest one.
func negotiate(requested string) string {
	for _, v := range versions {
		if v == requested {
			return v
		}
	}
	return versions[0]
}

// refused tells a command the project did not take: {"ok": false, ...}.
func refused(result json.RawMessage) bool {
	var outcome struct {
		OK *bool `json:"ok"`
	}
	return json.Unmarshal(result, &outcome) == nil && outcome.OK != nil && !*outcome.OK
}

func textResult(text string, isError bool) callResult {
	return callResult{Content: []content{{Type: "text", Text: text}}, IsError: isError}
}

func write(w http.ResponseWriter, res response) {
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(res)
}
