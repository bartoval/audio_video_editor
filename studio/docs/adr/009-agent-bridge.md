# ADR 009 — Agent bridge (MCP)

## Status

Accepted and implemented (2026-12-02). Builds on ADR 008. The bridge's host becomes the opt-in local helper (ADR 013); the protocol does not change. Removed from the repository on 2026-12-05 with the helper: the agent is paused, and a later one may run inside the app (WebMCP or a local model) on the same commands and their JSON Schemas.

## Context

ADR 008 gave the project one store and one way to change it: typed commands that validate their input, return a reason when they cannot run, and can be undone. `describeCommands()` already lists them with their arguments. The UI is now only one client of that API. The goal is a second client, an agent (Claude, through MCP), that reads and edits the same project with the same commands.

Three facts shape the design:

- **The project lives in the browser.** It is local-first (ADR 006): the open project is in the tab's project store and in IndexedDB, and it may never have been synced. The server cannot apply a command itself. It can only pass it to the tab that has the project open.
- **The server is the only fixed address.** An MCP client connects to a URL. The Go server is already running next to the app, and the browser can already receive server events over SSE.
- **There is no authentication.** The app is single user, and the server listens on all interfaces (`:8080`). An endpoint that edits projects must not be open to the network.

## Decision

### 1. The browser executes, the server relays

```
agent ──MCP──▶ Go server ──SSE──▶ browser tab ──▶ project store
      ◀────── result ◀──── POST ◀───────────────┘
```

1. The agent calls an MCP tool on the Go server: `POST /mcp`, JSON-RPC.
2. The server gives the call an unguessable id and sends it to the connected tab as an SSE event, `agent:request {id, tool, arguments}`.
3. The tab runs it against its project store (or library) and posts the result to `POST /api/v1/agent/results/{id}`.
4. The server answers the MCP call with that result. If no tab answers within 30 s, or none is connected, the call fails with a message the agent can act on: "Open a project in Studio and allow the agent".

The browser stays the owner of the project. The server holds no project state, only the pending calls.

### 2. Its own channel, not the workspace events

The bridge uses its own SSE stream, `GET /api/v1/agent/events`, independent of any project storage on the server (there is none since ADR 010): the agent reaches the project that exists only on this device. On connect, and whenever the open project changes, the tab sends which project it has open (uuid, title). The server keeps one connected tab: the last one that allowed the agent.

### 3. The agent opts in from the app

A switch in the app, "Allow agent", is off by default and lasts for the session. While it is off the tab does not connect to the bridge, so no call can reach the project. While it is on, the status bar shows that an agent may edit the project.

### 4. Tools

| Tool                                                 | Runs                   | Gives back                                                                        |
| ---------------------------------------------------- | ---------------------- | --------------------------------------------------------------------------------- |
| `get_project`                                        | read the project store | the project document, with each clip's length and the timeline length (selectors) |
| `list_library`                                       | read the audio library | id, name and duration of each audio, to add as clips                              |
| one tool per command (`clip_split`, `marker_add`, …) | `project.execute`      | `{ ok }` or `{ ok: false, error }`                                                |
| `run_commands`                                       | `project.transaction`  | the same; several commands as one undo step                                       |
| `undo`, `redo`                                       | the project history    | `{ ok }`                                                                          |

- Every change an agent makes goes through the same history: the user can undo it with Ctrl+Z, step by step. Each call is labelled "Agent: …" in the history.
- There is no save tool. Saving stays the user's action (decided with ADR 008), so an agent's changes stay unsaved until the user keeps them.
- Playback (play, seek) and the heavy server jobs (stems, scenes, export) are not tools in this first version.

### 5. Command schemas

To become MCP tools, commands need a JSON Schema for their arguments. Each command definition gets `schema`, a JSON Schema whose property descriptions replace today's `args` text. It is the only description of a command's input. `describeCommands()` and the MCP `tools/list` are both generated from it. Validation stays in `validate()`: the schema tells the agent the shape, and `validate()` still guards every call, from the UI or the agent.

### 6. MCP in the Go server, with the standard library

The server implements the parts of MCP the bridge needs over the Streamable HTTP transport, as plain JSON-RPC 2.0 on one `POST /mcp` endpoint answering `application/json`:

- `initialize`, `notifications/initialized`;
- `tools/list`;
- `tools/call`.

The tool list comes from the open tab, which sends its command schemas when it connects, so the server never duplicates them. This adds no dependency (ADR 001 spirit: only what is needed).

### 7. Safety

- `/mcp` and `/api/v1/agent/*` answer only on loopback (`127.0.0.1`, `::1`). Requests from other addresses get 403.
- `/mcp` rejects requests with an `Origin` header that is not local. This guards against DNS rebinding, as the MCP spec asks.
- `/mcp` requires `Authorization: Bearer <token>`. The token comes from `AGENT_TOKEN`; if it is unset, the server generates one at start and logs it.
- A result is accepted only for a pending call id, which is random and single use.

### 8. Code layout

- Server: `internal/agent` (the connected tab, its tools, kept in `agent-tools.json` in the user cache directory (`~/.cache/studio` on Linux) so a client that connects first still sees them, and the pending calls), `internal/mcp` (JSON-RPC handling), and `api/agent.go` (the bridge SSE stream, the session and result endpoints, and the loopback, Origin and token guards).
- Browser:
  - `services/agentBridge.js` connects when the agent is allowed, runs requests against `project`, the library and `describeCommands()`, and posts results;
  - the switch and its indicator live in the status bar ("Agent", "Agent connected").

## Decided in review (2026-12-02)

- One MCP tool per command, typed by the command's JSON Schema.
- The agent reaches a project only while "Allow agent" is on in that tab: off by default, for the session.
- No save tool: the user saves.
- MCP is implemented with the standard library, no new dependency.

## Consequences

- An agent edits the project exactly as the UI does: same validation, same undo, same saved format.
- The project must be open in a tab, with the agent allowed, for the agent to reach it. Nothing runs headless.
- Command schemas become part of every new command, which also documents the commands for people.
- The server gains a small relay with no project state; the local-first model (ADR 006) is unchanged.
