# Architecture

Where state lives and how the parts talk. Why: [adr/](adr/).

## State

| Owner                                 | Holds                                                                     | Changed by                                                             |
| ------------------------------------- | ------------------------------------------------------------------------- | ---------------------------------------------------------------------- |
| `src/project/`                        | the project: rows, clips, markers, bpm, video facts                       | commands (`project.execute`, `project.transaction`), undoable          |
| `store/uiStore`                       | session: active tool, snap, SuperZoom, Advanced, toasts                   | store actions                                                          |
| `lib/MasterClock`                     | time, playing, length; `playbackStore` mirrors it and owns the loop       | `PlaybackController`                                                   |
| IndexedDB (`services/local/`)         | saved projects, audio records, renders, peaks, thumbnails, the video file | Save (`api.backup`); the video file's `videoInfo` on import and delete |
| OPFS (`services/local/MediaFiles.js`) | each audio's original and conformed copy (float32, 48 kHz), ADR 016       | The import (`conform.worker.js`), files first and the record last      |

## Flow

- **Open**: `App` → `api.load()` (drops renders the saved project does not use) → `Mediator.open(saved)` loads the project store; the timeline and player draw from it.
- **Edit**: view → presenter → command → project store → `TracksController` (which sends the mix to the audio engine), `MarkerController` and the Inspector follow the store.
- **Play**: player or timeline → `PlaybackController` → the audio engine plays; `MasterClock` follows the time being heard (the engine's `heardTime()`), starts the video with the first sound and keeps it in step → `playbackStore` → views.
- **Audio** (ADR 015): `project/mix.js` turns the project into a mix (plain data); the engine (`lib/audio/engine`, one instance in `services/audioEngine.js`) plays it in the app's one `AudioContext` at 48 kHz, renders it offline for the export and plays the Inspector's draft as a preview over it. Outside `lib/audio/` nothing touches Web Audio (a test checks). Stretch and pitch render in a worker (rubberband WASM), cached by `renderId`. The engine is the WASM mixer in `lib/audio/mixer` (ADR 016), the only one: it holds no decoded audio, a reader worker fills its rings from the conformed files as it plays. Its loudness meters and a clip's gate, compressor and de-esser run in the module (ADR 024): `tap(…, 'loudness')` and `tap(clipId, 'reduction')` live, `measure()` offline. A clip's automation lanes (ADR 027) go into the mixer's memory and the module reads them itself. Clips go to buses and Master, with sends and Master's limiter (ADR 028); the solo is in `uiStore` and reaches the mix.
- **Export** (ADR 022): `services/local/LocalExport.js`. `exportAudio` writes the mix or its stems (`project/mixStems.js`, one render each) as WAV in a preset's format (`lib/export/presets.js`): the engine's `renderPieces` (the mixer's module in a worker, reading the files through rings) hands the audio on a second at a time, resampled to 44.1 kHz by the import's resampler where asked (`lib/export/resample.js`), dithered and written to OPFS (`lib/export/wav.js`); each file is reported against the preset (`lib/export/report.js`). Match target is the engine's `matchTarget`, measured in the same worker. Preview → `HeaderActionsService` → `exportProject`: a 16-bit WAV, or the MP4 muxer with the video copied (`lib/export/muxVideo`, mediabunny); an MP4's sound lasts as long as its picture. Stopped or failed, an export leaves no file.
- **Scenes**: video menu → `VideoPresenter` → `lib/video/detectScenes` (frames converted on workers) → `EVENT.SCENE_DETECTION_READY` → `MarkerController` → `marker.setScenes`; the thumbnail strip starts a tile at each scene marker.
- **Stems** (ADR 026): library → stems dialog (GPU or CPU) → `services/StemsService.js` → `lib/stems` workers → four stems in the library → `clip.toStems` on the timeline.

## Channels

Stores for shared state, direct calls for actions (`PlaybackController`, `Mediator`), `EventService` only for one-shot signals between components.

## Server

None since 2026-12-05: the local helper (ADR 013), with its stems and the agent bridge (ADR 009), left the repository. Studio separates stems in the browser, on the GPU or the CPU (ADR 026); projects never leave the browser (ADR 010).
