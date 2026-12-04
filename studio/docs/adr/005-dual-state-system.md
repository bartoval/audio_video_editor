# ADR 005 — Store + EventService (two state systems)

## Status

Superseded by ADR 008 (2026-12-02). The rule below is not what the code does today; ADR 008 replaces it area by area.

## Context

Components need two different kinds of communication:

1. **Shared state** — values read by multiple components continuously (playback time, track list, workspace config). These need `getState()` + `subscribe()` for reactive updates.
2. **One-shot coordination** — actions that trigger behavior in another component once (add tracks to timeline, video loaded, job completed). These are fire-and-forget signals.

Merging both into stores would force components to poll or watch for transient signals. Merging both into events would lose the ability to read current state synchronously.

## Decision

Use two systems with a clear rule:

- **Store** (`createStore`): if a value is read by more than one component, it belongs in a store
- **EventService** (`on` / `emitLocal`): if it triggers a one-time action in another component, use an event

## Consequences

- Clean separation: stores hold truth, events coordinate actions
- Components can read state anytime without subscribing to events they missed
- EventService also handles SSE (server-sent events) for backend communication — same API for local and remote events
- Contributors must learn both systems and know when to use which (documented in CONTRIBUTING.md)
- Risk of misuse: putting transient state in stores or persistent state in events. The rule above prevents this.

## Known problems (2026-12-02)

- Shared state also lives outside the stores: singleton services keep their own state and `onChange` listeners (`SnappingService`, `SuperZoomService`, `CutService`, `ScaleManager`), and presenters keep project data in private fields (`TrackPresenter`) that is copied into `timelineStore` by hand.
- Project changes happen directly in UI handlers; there is no command layer, so no shared undo/redo and no programmatic API.
- `EventService` was both the local event bus and the SSE client, so a listener could not tell local from remote events (split into `EventService` and `ServerEvents` on 2026-12-02).
- Some state was inferred from events instead of read from a store (the timeline scrubber guessed whether playback was running).
