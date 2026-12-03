# Architecture

Where state lives and how the parts talk. Why: [adr/](adr/).

## State

| Owner | Holds | Changed by |
|---|---|---|
| `src/project/` | the project: rows, clips, markers, bpm, video facts | commands (`project.execute`, `project.transaction`), undoable |
| `store/uiStore` | session: active tool, snap, SuperZoom, toasts | store actions |
| `lib/MasterClock` | time, playing, length; `playbackStore` mirrors it and owns the loop | `PlaybackController` |
| IndexedDB (`services/local/`) | saved projects, audio, renders, peaks, thumbnails | Save (`api.backup`); the video file's `videoInfo` on import and delete |

## Flow

- **Open**: `App` → `api.load()` (drops renders the saved project does not use) → `Mediator.open(saved)` loads the project store; the timeline and player draw from it.
- **Edit**: view → presenter → command → project store → `TracksController`, `MarkerController`, Inspector and each clip's `Audio` follow the store.
- **Play**: player or timeline → `PlaybackController` → `MasterClock` drives video and Web Audio → `playbackStore` → views.
- **Audio**: one `Audio` per clip (`lib/audio/`) plays a region of a library file; stretch and pitch render in a worker (rubberband WASM), cached by `renderId`.
- **Export**: Preview → `HeaderActionsService` → `services/local/LocalExport.js`: `lib/export/renderMix` plays the clips through the playback nodes in an `OfflineAudioContext`, then a WAV, or an MP4 with the video copied (`lib/export/muxVideo`, mediabunny), written to OPFS.
- **Scenes**: video menu → `VideoPresenter` → `lib/video/detectScenes` (frames converted on workers) → `EVENT.SCENE_DETECTION_READY` → `MarkerController` → `marker.setScenes`; the thumbnail strip starts a tile at each scene marker.
- **Agent**: MCP → Go server → `services/agentBridge.js` → the same commands (ADR 009).

## Channels

Stores for shared state, direct calls for actions (`PlaybackController`, `Mediator`), `EventService` only for one-shot signals between components.

## Server

`server/` is the opt-in local helper (ADR 013): stems with CUDA (`POST /api/v1/stems`, `services/StemsServer.js`) and the agent bridge. It stores nothing; projects never leave the browser (no sync since 2026-12-03, ADR 010).
