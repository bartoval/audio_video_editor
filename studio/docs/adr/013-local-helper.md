# ADR 013 — Local helper: an opt-in companion process

## Status

Accepted (2026-12-03). Built: the helper, Studio's routing and the stems protocol (sections 1, 3 and 4); not yet the pairing token and the CORS allow-list (section 2). Amends ADR 010 (no server) and moves the host of ADR 009's agent bridge. Amended by ADR 026 (2026-12-05): Studio no longer sends stems to the helper; it separates them in the browser, on the GPU or the CPU. Then removed from the repository the same day, the agent bridge (ADR 009) with it: Studio has no server.

## Context

ADR 010 removes the server: Studio is static files plus the browser. Two things the browser cannot do on its own remain:

- **Stems without WebGPU.** The SCNet engine (ADR 011) needs WebGPU, which most of Linux lacks by default (also the development machine), as do Firefox outside Windows and Apple Silicon and older systems. A CPU path in the browser is not practical: native SCNet on the CPU peaks at 6.4 GB with 20 s chunks, beyond 32-bit WebAssembly, and shorter chunks lose quality (ADR 011, section 6).
- **The agent bridge (ADR 009).** An MCP client needs an address to connect to, and a browser tab cannot accept connections.

Both are solved today by the Go server, which also holds workspaces, sync, uploads and events that ADR 010 removes.

## Decision

### 1. An opt-in local helper

The Go server shrinks to a **helper**: one executable that the user downloads and starts only if they want it. Studio works without it; it only adds:

- **stems** with native steammeros (CPU, or CUDA where available), for machines without WebGPU or for speed;
- **the agent bridge** of ADR 009, unchanged in protocol.

It keeps nothing: no workspaces, library, uploads, sync, video, export or scenes (those are gone or in the browser). On first start it downloads steammeros' model and runtime (`stems.Prepare`, as today).

### 2. Pairing and security

- The helper listens on **loopback only** (`127.0.0.1`, `::1`).
- It answers only requests from **Studio's origins** (CORS allow-list, configurable for development) and with the **pairing token**. Without the token, any website open in the browser could use it.
- **Pairing:** at start the helper prints a link that opens Studio with the token in the URL fragment (not sent to any server). Studio stores it per origin and sends it as `Authorization: Bearer` on every request. A new token (helper flag) unpairs every Studio.
- The agent bridge keeps its own guards (loopback, Origin check, bearer token: ADR 009).
- Browsers may ask the user before a website reaches the local machine (Chrome's local network access); the opt-in flow below is where that happens.

### 3. In Studio

- **Settings → Local helper**, off by default. On: Studio looks for the helper (`GET /api/v1/health` at the configured port) and shows "Helper connected" in the status bar, as it does for the agent.
- **Stems are routed** (built 2026-12-03, `StemsService.availableEngine()`; replaced by the stems dialog's choice of GPU or CPU, ADR 026), checked on each separation:
  1. helper running and offering stems (`/api/v1/health` says `"stems": true`) → the helper: running it is the opt-in, and with CUDA it is faster (a 3:50 song in under 30 s, against 50 s in the browser);
  2. otherwise, WebGPU on a real GPU → the browser engine;
  3. otherwise the command says what to enable (WebGPU, or the helper).

  Both produce the same stems: the SDR gate (ADR 011) compares the browser engine with native steammeros, and keeps doing so. Both write them to the library the same way.

### 4. Stems protocol

Built 2026-12-03 (`server/internal/api/stems.go`, `studio/src/services/StemsServer.js`). Stateless, one request per job:

1. `POST /api/v1/stems?sampleRate=&channels=` with the track **already decoded** by Studio: float32 little-endian, planar (channel after channel), at its own rate. The helper needs no ffmpeg: steammeros resamples to 44.1 kHz and back by itself.
2. The response streams JSON lines, `{"progress": 0..1}` while it runs, then `{"error": "..."}` or a header `{stems, channels, frames, sampleRate, blockFrames}`, followed by the stems in blocks of up to `blockFrames` frames, each block `[stem][channel][frame]` float32. Studio writes each block to OPFS as it arrives, like the browser engine's output.
3. Closing the request cancels the job. The helper runs one job at a time and keeps nothing on disk.

Not done yet: the pairing token and the CORS allow-list of section 2. Until then the endpoint answers only loopback requests from a local origin, which covers development through Vite's proxy, not a Studio served from elsewhere.

### 5. Code

- `server/` keeps `separation` (steammeros), `mcp`, `agent`, and what they need (events, health); everything else goes as ADR 010 planned. The stateless `stems` endpoint replaced the workspace-bound one (and its zip) on 2026-12-03.
- Studio: a small helper client, the setting, and the stems routing. The rest of the app does not know whether a helper exists.
- Building and distributing the executable stay outside this repository, like deployment.

## Consequences

- Studio still needs no backend; nobody who has WebGPU and no agent installs anything.
- Machines without WebGPU get stems at native quality, with one opt-in download.
- Two implementations of stems exist (browser and native). They are kept identical by the SDR gate, not by sharing code.
- The Go toolchain and steammeros remain in the repository, for the helper only.
- One more thing for the user to understand: the setting explains what the helper is for and when it is not needed.

## Alternatives considered

- **No helper (ADR 010 as it was):** simplest, but no stems at all without WebGPU, and the agent needs a process anyway.
- **Keep the full server:** works, but keeps sync, workspaces and uploads that have no use.
- **A hosted helper:** no install, but the user's audio would leave their machine and someone has to run it.
- **Stems on the CPU in the browser (WASM):** no install, but beyond 32-bit WebAssembly's memory with 20 s chunks, and slower; postponed.
