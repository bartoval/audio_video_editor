package api

import (
	"bufio"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

const testAgentToken = "test-token"

// mcpCall sends one JSON-RPC request to /mcp and returns the status and the decoded answer.
func mcpCall(t *testing.T, url, body string, headers map[string]string) (int, map[string]any) {
	t.Helper()
	req, _ := http.NewRequest("POST", url+"/mcp", strings.NewReader(body))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+testAgentToken)
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]any
	json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

// toolText is the text a tools/call answered, and whether it is an error.
func toolText(t *testing.T, answer map[string]any) (string, bool) {
	t.Helper()
	result, _ := answer["result"].(map[string]any)
	items, _ := result["content"].([]any)
	if len(items) != 1 {
		t.Fatalf("tools/call answer: %v", answer)
	}
	isError, _ := result["isError"].(bool)
	return items[0].(map[string]any)["text"].(string), isError
}

// fakeTab opens the agent stream as a Studio tab and announces one tool.
func fakeTab(t *testing.T, srv *httptest.Server, session string) *bufio.Reader {
	t.Helper()
	res, err := http.Get(srv.URL + "/api/v1/agent/events?session=" + session)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { res.Body.Close() })
	stream := bufio.NewReader(res.Body)
	readEvent(t, stream) // connected
	announce := `{"project":{"uuid":"p1","title":"Song"},"tools":[{"name":"clip_split","description":"Split a clip","inputSchema":{"type":"object"}}]}`
	if status, body := call(t, srv, "PUT", "/api/v1/agent/sessions/"+session, announce); status != 200 {
		t.Fatalf("announce: %d %s", status, body)
	}
	return stream
}

// readEvent returns the data of the next SSE event.
func readEvent(t *testing.T, stream *bufio.Reader) map[string]any {
	t.Helper()
	for {
		line, err := stream.ReadString('\n')
		if err != nil {
			t.Fatal(err)
		}
		if data, ok := strings.CutPrefix(strings.TrimSpace(line), "data: "); ok {
			var event map[string]any
			if err := json.Unmarshal([]byte(data), &event); err != nil {
				t.Fatal(err)
			}
			return event
		}
	}
}

func TestAgentMCPGuards(t *testing.T) {
	srv := newTestServer(t)
	initialize := `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-03-26"}}`

	if status, _ := mcpCall(t, srv.URL, initialize, map[string]string{"Authorization": "Bearer wrong"}); status != 401 {
		t.Errorf("wrong token: status %d, want 401", status)
	}
	if status, _ := mcpCall(t, srv.URL, initialize, map[string]string{"Origin": "https://evil.example"}); status != 403 {
		t.Errorf("foreign origin: status %d, want 403", status)
	}

	// Another machine on the network cannot reach the agent endpoints
	remote := httptest.NewRequest("POST", "/api/v1/agent/results/x", strings.NewReader("{}"))
	remote.RemoteAddr = "192.168.1.20:5000"
	rec := httptest.NewRecorder()
	localOnly(http.NotFoundHandler()).ServeHTTP(rec, remote)
	if rec.Code != 403 {
		t.Errorf("remote address: status %d, want 403", rec.Code)
	}

	status, answer := mcpCall(t, srv.URL, initialize, map[string]string{"Origin": "http://localhost:8081"})
	result, _ := answer["result"].(map[string]any)
	if status != 200 || result["protocolVersion"] != "2025-03-26" {
		t.Fatalf("initialize: %d %v", status, answer)
	}
	if status, _ := mcpCall(t, srv.URL, `{"jsonrpc":"2.0","method":"notifications/initialized"}`, nil); status != 202 {
		t.Errorf("notification: status %d, want 202", status)
	}
}

func TestAgentCallReachesTheTab(t *testing.T) {
	srv := newTestServer(t)
	callSplit := `{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"clip_split","arguments":{"clipId":"a","time":4}}}`

	// No tab allowed the agent: the call says what to do
	_, answer := mcpCall(t, srv.URL, callSplit, nil)
	if text, isError := toolText(t, answer); !isError || !strings.Contains(text, "turn on Agent") {
		t.Fatalf("without a tab: %q %v", text, isError)
	}

	stream := fakeTab(t, srv, "tab-1")

	_, answer = mcpCall(t, srv.URL, `{"jsonrpc":"2.0","id":1,"method":"tools/list"}`, nil)
	tools := answer["result"].(map[string]any)["tools"].([]any)
	if len(tools) != 1 || tools[0].(map[string]any)["name"] != "clip_split" {
		t.Fatalf("tools/list: %v", answer)
	}

	// The tab answers the call it receives: refused, then taken
	for _, want := range []struct {
		result  string
		isError bool
	}{
		{`{"ok":false,"error":"clip.split: time must be inside the clip"}`, true},
		{`{"ok":true}`, false},
	} {
		done := make(chan map[string]any, 1)
		go func() {
			_, answer := mcpCall(t, srv.URL, callSplit, nil)
			done <- answer
		}()
		request := readEvent(t, stream)
		payload := request["payload"].(map[string]any)
		if request["type"] != "agent:request" || payload["tool"] != "clip_split" {
			t.Fatalf("tab received %v", request)
		}
		args := payload["arguments"].(map[string]any)
		if args["clipId"] != "a" || args["time"] != float64(4) {
			t.Fatalf("arguments: %v", args)
		}
		if status, body := call(t, srv, "POST", "/api/v1/agent/results/"+payload["id"].(string), `{"result":`+want.result+`}`); status != 200 {
			t.Fatalf("result: %d %s", status, body)
		}
		text, isError := toolText(t, <-done)
		if text != want.result || isError != want.isError {
			t.Errorf("answer %q isError %v, want %q %v", text, isError, want.result, want.isError)
		}
		// An id is good for one answer only
		if status, _ := call(t, srv, "POST", "/api/v1/agent/results/"+payload["id"].(string), `{"result":{}}`); status != 404 {
			t.Errorf("second answer: status %d, want 404", status)
		}
	}

	if status, _ := call(t, srv, "PUT", "/api/v1/agent/sessions/other", `{"project":{},"tools":[]}`); status != 409 {
		t.Errorf("announce without a stream: status %d, want 409", status)
	}
}
