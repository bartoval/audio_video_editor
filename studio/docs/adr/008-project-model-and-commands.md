# ADR 008 — Project model and typed commands

## Status

Accepted (2026-12-02) and implemented: every step of the Migration is done. Replaces ADR 005.

## Context

The project's data has no single home. A clip lives in `ZoneModel`, `TrackModel`, private fields of `TrackPresenter` (mute, fades), the `Audio` object (pan, gain), view helpers and a stale copy in `timelineStore.tracks`. Markers, row order and selection live only in components or the DOM. Every change is made in a UI handler, so there is no undo/redo and no programmatic API.

The goal is a DAW that an agent can drive: it must read the same state and make the same changes as the UI, through the same path.

The first slice is already in place: a clip is described by a region of a library audio (`sourceStart`/`sourceEnd`) plus an absolute stretch and pitch, and the rendered audio is only a cache.

## Decision

### 1. Three kinds of state, three owners

| Kind    | Examples                                                           | Saved      | Undoable | Owner                                                        |
| ------- | ------------------------------------------------------------------ | ---------- | -------- | ------------------------------------------------------------ |
| Project | clips, rows, markers, video facts, bpm                             | yes (Save) | yes      | `projectStore`                                               |
| Session | selection, active tool, zoom and scroll, snap, SuperZoom, open tab | no         | no       | `uiStore`                                                    |
| Runtime | playhead time, playing, render status, server jobs                 | no         | no       | the engine; read through `playbackStore` and an engine store |

Only project state goes through commands. Session state keeps plain store actions, and runtime state is written only by its owner.

### 2. The project is plain data

The saved document and the store hold the same JSON:

```js
/** @typedef {{
 *   version: 2,
 *   video: { duration: number, displayAspectRatio: string } | null,
 *   bpm: number,
 *   rows: Array<{ id: string }>,              // order = display order
 *   clips: Record<string, Clip>,
 *   markers: Array<{ id: string, time: number, label: string, type: 'user' | 'scene' }>
 * }} Project */

/** @typedef {{
 *   id: string,
 *   rowId: string,
 *   audioId: string,                          // library audio
 *   label: string,
 *   start: number,                            // timeline seconds
 *   source: { start: number, end: number },   // seconds of the library audio
 *   stretch: number,                          // 0.5-2, steps of 0.01
 *   pitch: number,                            // semitones
 *   gain: number, pan: number, muted: boolean,
 *   fadeIn: number, fadeOut: number, fadeInCurve: FadeCurve, fadeOutCurve: FadeCurve
 * }} Clip */
```

- Anything that can be computed is not stored. A clip's length is `(source.end - source.start) * stretch`, and the timeline's length comes from the clips and the video. Small selectors in `project/selectors.js` compute these values.
- Updates are immutable: a command returns a new project and shares the parts it did not touch, so subscribers can compare by reference.
- Loading runs `migrateProject(saved)`, which turns version 1 (the flat `tracks` array, including the old cut fields that `TrackConfig.fromFlat` handles today) into version 2. That conversion then lives in one place.

### 3. Commands are the only way to change the project

```js
/** @typedef {{ type: string } & Record<string, unknown>} Command */
/** @typedef {{ ok: true } | { ok: false, error: string }} CommandResult */

/** Each command type: */
{
  validate(project, command) → string | null,   // reason it cannot run
  apply(project, command) → { project, inverse: Command }
}
```

- `execute(command)` validates the command, applies it, records its inverse, bumps `revision` and notifies subscribers. It returns `CommandResult` and does not throw on bad input. An agent gets a reason it can act on.
- Commands are pure functions of the project and their arguments: no DOM, no audio, no fetch. They are tested without a browser.
- The first command set:
  - **clips**: `clip.add`, `clip.remove`, `clip.move` (start, row), `clip.split` (time), `clip.cut` (range), `clip.duplicate`, `clip.setStretch`, `clip.setPitch`, `clip.setGain`, `clip.setPan`, `clip.setFades`, `clip.setMuted`, `clip.rename`;
  - **rows**: `row.add`, `row.remove`, `row.move`;
  - **markers**: `marker.add`, `marker.move`, `marker.rename`, `marker.remove`, `marker.setScenes`;
  - **project**: `project.setBpm`, `project.setVideo`, `project.clearVideo`.
- `transaction(label, fn)` groups commands into one undo step, for example a split, or a multi-clip action.

### 4. Undo and redo come from the inverses

- Every undo step holds the inverse commands of one `execute` or one transaction. Redo re-runs the originals.
- History is capped (200 steps), cleared when a project loads, and kept across Save. Session changes such as selection or zoom are not in it.
- Ctrl+Z and Ctrl+Shift+Z go through `ShortcutService`.
- `isDirty = revision !== savedRevision`: the header can show unsaved changes, and Save stays manual. Autosave is out of scope. Built 2026-12-05: a dot on Save, and the browser asks before leaving, while the project has changes since its Save. An Inspector draft is not the project's: it counts only once applied, and Save leaves it out.

### 5. Gestures preview, then commit once

During a drag (move, stretch, fade handles, Inspector sliders), the view shows a preview of its own and the project does not change. On release it sends a single command. Undo then steps over whole gestures, and an agent sees the same commands a user produces.

The Inspector edits a draft: its changes are heard and seen on the clip (a preview over the project's clip), and **Apply changes** sends them as one transaction, one undo step; **Cancel**, choosing another clip or closing the Inspector drops them. (Removed on 2026-12-02 in favour of plain commands; brought back on 2026-12-03 at the user's request: trying a sound and going back must not take an undo per slider.)

### 5b. Renders are a cache outside the project

Audio rendered at a stretch or pitch (derived audio) is not part of the project. A render is stored on the device under an id computed from `(audioId, source.start, source.end, stretch, pitch)` (`lib/audio/renderId.js`), so clips, copies, undone steps and reloads that ask for the same render find it; a missing one is rendered again from the region. `derivedId` leaves the clip; the export, in the browser (ADR 010), plays the same renders, made again from the region when missing. When a project opens, the renders its clips do not use are deleted (`services/local/Renders.js`, 2026-12-03): undo history is empty then, and within a session every render stays, so undo and redo never wait for one.

### 5c. Undo leaves the selection alone

Undo and redo change only the project. A selected clip that no longer exists is dropped from the selection.

### 6. Views and audio follow the store

- Presenters render from `projectStore` (plus `uiStore` for selection and tools) and send commands. They hold no project data. `TrackModel` and the copy of clips in `ZoneModel` go away; `timelineStore.tracks` goes away.
- The timeline (`TracksController`) subscribes to `projectStore` and keeps one clip presenter, with its `Audio`, per clip:
  - it creates and releases them as clips come and go;
  - each presenter's `update(clip)` sets gain, pan and fades in place;
  - and re-renders when the stretch or pitch change; the clip shows a skeleton meanwhile.
- `MasterClock` owns time and playing state. `playbackStore` mirrors it, and its actions stop driving the clock as a side effect.

### 7. One API for the UI and for an agent

`project/index.js` exports `getProject()`, `subscribe()`, `execute()`, `transaction()`, `undo()` and `redo()`, plus a description of every command (name, arguments, meaning) generated from the same definitions. The UI uses nothing else. A later bridge (browser ↔ Go server ↔ MCP) exposes the same API to an agent.

## Migration

The app keeps working after each step:

1. Done (2026-12-02). `project/` module: types, store, `execute`/`transaction`/history, `migrateProject`, selectors, with unit tests.
2. Done (2026-12-02). **Clips**: Save writes the project document (the saved state keeps it under `project`, built by `services/local/savedState.js`; markers stay beside it until step 3); load opens it with `migrateProject`; `TracksController` draws rows and clips from the store and turns tools, drags, drops and Inspector edits into commands; each `TrackPresenter.update(clip)` keeps its view and its `Audio` in line with the clip; Ctrl+Z, Ctrl+Shift+Z and Ctrl+Y undo and redo; the export builds its tracks from the project (`project/exportTracks.js`).
3. Done (2026-12-02). **Markers and scenes**: `MarkerController` draws the project's markers and sends marker commands (add, move by drag, rename, remove, clear in one step, scenes from detection); the saved state keeps them inside the project document, and `migrateProject` takes markers saved beside it; markers are no longer moved when the timeline gets shorter.
4. Done with step 2. **Rows**: order comes from `project.rows`, no longer from the DOM.
5. Done (2026-12-02). **Cleanup**: `timelineStore` and the store persistence removed (old `ui:<uuid>:*` records are deleted at startup); unused store parts removed (transcription setters, playback speed); the snapping grid reads `project.bpm`; new projects start with a project document; the server no longer syncs or serves derived audio. `ZoneModel` keeps only the on-screen position of a clip during a drag (the preview). The durations kept in several places were settled in step 6.
6. Done (2026-12-02). **Playback**: `MasterClock` owns time, playing state and length, and tells its subscribers every change, ticks included; `playbackStore` mirrors it (`sync`) and owns only the loop and its slice, never driving the clock; `PlaybackCommands`, `PlaybackController` and `PlaybackLoop` drive the clock (the loop sees the clock stop at the end); without a video the length comes from `selectors.projectDuration`. The ruler, minimap and thumbnails keep the length they are drawn at, set by the `Navigator`.
7. Done (2026-12-02). **Agent API**: commands carry a JSON Schema, and an agent reaches the open project through MCP; see ADR 009.

Follow-ups (2026-12-02):

- The video's facts live in `project.video`, set when the project opens and cleared when the video is deleted, with `execute(command, { record: false })`: a file's facts are not undoable and are not saved.
- Snap and SuperZoom are session switches in `uiStore`; snap targets are read from the project.
- Fewer channels: playback controls call `PlaybackController`; the Mediator's open, load video and data are methods (`Mediator.open`), not request events; markers are followed through the project store. `EventService` is only the local bus (`on`, `emitLocal`) for one-shot signals between components; the server's stream is `ServerEvents`, which goes with the server.
- Only Save writes the project (2026-12-03). Importing or deleting the video changes only the project's `videoInfo`, its one reference to the file (IndexedDB v9 dropped the saved `video` URL), since the old file is gone; the open project keeps its unsaved changes and its undo history (`Mediator.attachVideo`).
- Transcriptions are removed (2026-12-03): nothing made them since the Python worker went. A transcript feature would come back as project data with its own command.

## Decided in review (2026-12-02)

- The Inspector draft is removed: undo replaces it. Reversed on 2026-12-03: the draft is back, kept with Apply changes in one undo step (section 5).
- Renders live in a cache outside the project (5b).
- Undo leaves the selection alone (5c).

## Consequences

- One place to read the project and one way to change it; the agent and the UI cannot drift apart.
- Commands and the model are tested without DOM or audio, which is most of the logic that broke this week: regions, split math, stretch.
- More code goes through one module, and every new feature needs its commands first.
- The migration is large. Doing it area by area keeps each step shippable, but old and new paths coexist until step 5.
