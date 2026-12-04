# Studio

Browser-based video/audio editor: multi-track timeline, waveforms, time-stretch, scene detection and stem separation (on the GPU in the browser, or with [steammeros](https://github.com/bartoval/steammeros) through the optional local helper).

Single-user, no authentication: run it locally or behind a protected network, never exposed publicly.

## Layout

```
studio/            Frontend (vanilla JS, Vite)
server/            Optional local helper (Go): stems with steammeros, agent bridge
```

## Requirements

- [Node.js](https://nodejs.org/en/download) 22.12+ (24 LTS recommended)
- For the optional local helper: [Go](https://go.dev/dl/) 1.26+ and a C++20 compiler (for steammeros via cgo)

## Run locally

```bash
cd studio && npm install && npm run dev      # :8081
```

Open <http://localhost:8081>. Everything runs in the browser; projects stay on this device.

### Local helper (optional)

It separates stems natively, for machines without WebGPU or for speed with CUDA, and hosts
the agent bridge (ADR 013). Studio uses it when it is running:

```bash
cp "setup-env example.sh" setup-env.sh   # once, then edit the values
source setup-env.sh
cd server && go run .                    # :8080, in its own terminal
```

The Go server prepares the stem model and runtimes on first start and reuses them
offline afterward. It uses NVIDIA on Linux x86-64 when detected, otherwise CPU;
GPU inference needs a driver supporting CUDA 13. For fast GPU mode (mixed precision),
start the Go server with:

```bash
cd server
STEMS_DEVICE=cuda-fast go run .
```

Set `STEMS_DEVICE=off` to skip stems. No separate steammeros checkout is needed.

## Agent (MCP)

Experimental (ADR 009). With the local helper running, it logs its MCP endpoint
(`http://localhost:8080/mcp`) and the bearer token to send (`AGENT_TOKEN`, or a new one at each
start). Start Studio with `VITE_AGENT=true npm run dev` to show the status bar switch that lets
the agent in, then point an MCP client at the endpoint with
`Authorization: Bearer <token>`.

## Tests

```bash
cd server && go test ./...
cd studio && npm test && npm run typecheck
```

## Configuration

| Variable | Used by | Default | Notes |
| --- | --- | --- | --- |
| `PORT` | server, studio dev | `8080` | API port; `npm run dev` proxies to it (or to `VITE_API_URL`) |
| `STEMS_DEVICE` | server | `auto` | `auto`, `cpu`, `cuda`, `cuda-fast` (mixed precision), `off` |
| `STEMS_CUDA_DEVICE` | server | `0` | GPU index, when the machine has more than one (setting it implies `cuda`) |
| `AGENT_TOKEN` | server | new at each start | Bearer token an MCP client sends |
| `VITE_AGENT` | studio dev | unset | `true` shows the agent switch in the status bar |

The full list is in `setup-env example.sh`.
