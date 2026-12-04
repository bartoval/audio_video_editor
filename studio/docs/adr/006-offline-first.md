# ADR 006 — Local-first persistence

## Status

Accepted. Updated 2026-12-02: describes the local-first design that replaced the online/offline fallback. Superseded by ADR 010 wherever it involves the server: **Sync server** was removed on 2026-12-03, projects live on one device only, and stems, scene detection and export run in the browser (stems can also use the local helper of ADR 013).

## Context

Studio runs in the browser and must keep working without the server. A DAW session can contain hours of editing — losing state is unacceptable, and editing must not depend on the network.

## Decision

The browser is the primary copy of every project. Project state, the audio library, derived audio, video, waveform peaks and video thumbnails live in IndexedDB (`services/local/`); the app loads and saves only there. A service worker caches the app shell so the app opens offline.

The server is touched only by an explicit **Sync server** action (`services/local/ProjectSync`): it first pushes every local project (state and media not yet sent), then downloads the projects that exist only on the server. Stem separation, scene detection and export also need the server; stems and scenes run as background jobs whose completion arrives over SSE.

## Consequences

- Editing, playback and local media work fully offline; nothing is sent until the user syncs
- One device is the source of truth: a push overwrites the server copy with no revision check, and a project already on the device is never refreshed from the server. Two devices, or edits made on the server, can lose work (known risk; a revision check is planned)
- Large projects use significant browser storage (audio and video blobs)
- Server-only features (stems, scene detection, export) require a synced project
