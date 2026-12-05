# ADR 015 — Audio engine boundary

## Status

Accepted (2026-12-03). Builds on ADR 004 (waveform sources), ADR 008 (project, renders as a cache), ADR 010 (export in the browser) and ADR 014 (clip EQ). Its interface stands; the native graph that played it is replaced by the WASM mixer of ADR 016 (removed in its stage 4b, 2026-12-04): the sections on nodes, their goldens and their measures below are this ADR's history.

## Context

Studio is heading to a professional, offline-first browser DAW that works on existing sources (no recording), at two levels: the composition (many clips over time) and the single source or stem. We want a hybrid engine: native Web Audio nodes where they are good (gain, biquad, delay, panner, waveshaper), our own DSP in an AudioWorklet or WASM only where the platform falls short:

- **Memory.** Every source is decoded whole into RAM (float32, about 23 MB per stereo minute at 48 kHz). Large projects will need streaming from OPFS.
- **Determinism.** `DynamicsCompressorNode` is not specified algorithmically and sounds different across browsers; there is no native limiter, gate, de-esser, LUFS or true-peak meter.
- **Resampling.** `decodeAudioData` resamples to the context's rate, with a quality that differs per browser.

Today the Web Audio code has no boundary:

- **Nodes are built in four places**, each with its own wiring: `lib/audio/Audio.js` (one object per clip, built by `TrackPresenter`), `lib/export/renderMix.js` (the same `Volume`, `Pan` and EQ classes, wired again), the Inspector's `ClipPreview` (its own `AudioContext`, a `StereoPannerNode` where playback uses a `PannerNode`, no fades) and the library's `LibraryPlaybackEngine` (a media element in its own context, with an analyser).
- **Presenters drive nodes directly:** `TrackPresenter.update` sets gain, pan, fades and EQ on its `Audio`, `hearEq` and `listen` change the filters during a drag, `InspectorPresenter` talks to `ClipPreview`.
- **Decoding happens in five places**, not all at the same rate: `BufferUtils.decode` (the playback context, at the device's rate), `WaveformPeaks`, `StemsService`, `LocalMedia.importAudio` and the stretch worker's output. The export runs at 48 kHz, so on a 44.1 kHz device it plays sources decoded at another rate than playback.
- **Transport is split:** `Ctx` (`Scheduler`) starts every clip on the `AudioContext` clock once per play, while `MasterClock` advances on `requestAnimationFrame` and moves the picture; the audio is never corrected after it starts, and a clip whose audio is ready late starts late at the offset computed for the start.

Changing the engine behind this means touching presenters, the Inspector and the export each time. And there is no measure of what it must change: neither whether the export stays the same, nor at which size a project runs out of memory or glitches.

## Decision

### 1. The mix: a plain description of what to play

A pure selector, `mix(project)` (in `project/`, next to the selectors), turns the project into a serializable mix. The engine never reads the project. With the session's solo it is `mix(project, session)` (ADR 028).

```js
/** @typedef {{
 *   version: 1,
 *   sources: Record<string, {              // key: the source key, shared by clips that play the same audio
 *     audioId: string,
 *     region: { start: number, end: number } | null,  // seconds of the library audio; null: the whole file
 *     stretch: number, pitch: number
 *   }>,
 *   clips: Record<string, {
 *     source: string,                      // a key of sources
 *     start: number,                       // timeline seconds
 *     offset: number, duration: number,    // window inside the source's audio, seconds (below)
 *     gain: number, pan: number, muted: boolean,
 *     fades: { in: number, out: number, inCurve: FadeCurve, outCurve: FadeCurve },
 *     inserts: Array<{ id: string, type: 'eq', params: Eq }>,
 *     output: string,                      // a bus id, 'master' by default
 *     sends: Array<{ to: string, gain: number }>  // dB, after its chain and pan
 *   }>,
 *   buses: Record<string, {                // Master and the project's buses (ADR 028)
 *     name: string, kind: 'master' | 'bus' | 'return',
 *     gain: number, pan: number, muted: boolean,
 *     inserts: Array<{ id: string, type: string, params: object }>,
 *     sends: Array<{ to: string, gain: number, pre: boolean }>,
 *     output: string | null,               // null: the speakers
 *     fed: boolean, heard: boolean         // what may be skipped; a solo resolved
 *   }>,
 *   busOrder: string[]                     // each bus after those going into it, Master last
 * }} Mix */
```

- **The project keeps `clip.eq`** (ADR 014); the selector maps it to `inserts: [{ id: 'eq', type: 'eq', params: clip.eq }]`. Effects are project fields; inserts are how the engine sees them.
- **`offset` and `duration`** are seconds of the audio the source plays. An unstretched clip shares the whole library file as its source (`region: null`): `offset` is the region's start, `duration` its length. A stretched or pitched clip plays its render of the region (`region` set, keyed by `renderId`, ADR 008): `offset` is 0 and `duration` is the stretched length.
- The selector keeps the identity of what did not change (a clip's mix entry is memoized on the clip object), so the engine diffs by reference.
- **It grows without changing shape.** A new effect is a new `type` in `inserts`. A bus is a new entry in `buses`, and a clip or bus goes to it by `output`. Sends are `sends` on clips (`[{ to, gain }]`) and buses (`[{ to, gain, pre }]`, `pre`: before the fader; ADR 028). Automation: a clip's `automation` holds lanes by parameter, offsets from its values, in seconds from the clip's start (the project keeps them in seconds of the library audio, ADR 027); a bus's will be in timeline seconds. Only Master's limiter has latency, which the engine counts itself (ADR 028).

### 2. The engine interface

One module, `src/lib/audio/engine/`, one entry. Callers know these calls and nothing else:

| Call                                             | Meaning                                                                                                                                                                                                                                           |
| ------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `setMix(mix)`                                    | Follow a new mix. The engine compares it with the previous one and changes only what differs: voices created and released as clips come and go, parameters set in place (ramped while playing), a source loaded or rendered when its key changes. |
| `play(time)`, `pause()`, `seek(time)`            | Transport, called by `PlaybackController` with `MasterClock`'s time, as `Scheduler` is today.                                                                                                                                                     |
| `renderOffline(mix, { start, end, sampleRate })` | The export: the same graph builder in an `OfflineAudioContext`.                                                                                                                                                                                   |
| `measure(mix, { start, end, target })`           | The loudness of a range, measured offline as the export renders it (ADR 024).                                                                                                                                                                     |
| `source(clipId)`                                 | What a clip plays, for drawing: a `WaveformSource` (ADR 004: duration and min/max columns) and its loading state. Never PCM, so streaming changes no caller.                                                                                      |
| `status`                                         | A read-only subscription: which sources are ready (renders for stretch and pitch included), underruns, errors. `play()` and the clip's skeleton depend on it.                                                                                     |
| `tap(target, kind)`                              | Read-only measures: `spectrum` after a clip's EQ, `loudness` of the master or a clip, `reduction` of a clip's dynamics (ADR 024), `capture` of the master.                                                                                        |
| `decode(blob, { sampleRate })`                   | The only decoding: library files, peaks, stems. The rate defaults to the project's.                                                                                                                                                               |
| `audition(...)`, `playFile(...)`                 | Previews outside the timeline (section 3) and the library's mini player.                                                                                                                                                                          |
| `compare(clipId)`, `hear(side)`                  | Before/After of a clip's draft: two voices in sync, one heard, loudness-matched (ADR 017 §3).                                                                                                                                                     |

- **One `AudioContext` for the whole app**, owned by the engine. The timeline, `audition` and `playFile` all play in it.
- **The project rate.** The context is created at the project rate, 48 kHz (`new AudioContext({ sampleRate })`), the same as the export, and `decode()` decodes at that rate by default. Playback and export then run the same graph on the same samples. A source at another rate is resampled once, by the browser's decoder, and cached decoded. Our own resampler, the same in every browser, is a later step.
- **One graph builder** for playback and export: a clip is wired as source → fades → gain → inserts → pan → its bus, the same in both.

### 3. Previews are overrides on the mix

- `setPreview(clipId, fields | null)` lays fields over a clip of the mix without changing the project: the Inspector's draft and a band being dragged (`hearEq` today). The engine hears `mix` with the overrides on top; `null` takes them away.
- `listen(clipId, band | null)` hears one band alone (ADR 014's Listen) on that clip, wherever it plays.
- `audition(clipId, { from })` plays one clip of the mix alone, with its overrides, from a time in it: the Inspector's preview. It is built by the same graph builder, so it has the timeline's pan law; it replaces `ClipPreview`'s nodes and context.

### 4. The rule

Outside `src/lib/audio/`, nothing creates an audio context, creates or connects an `AudioNode`, loads a worklet or calls `decodeAudioData`.

A unit test scans `src/` (except `src/lib/audio/` and the tests) for `new AudioContext`, `new OfflineAudioContext`, `.create<Node>(`, `new <Node>Node(`, `audioWorklet` and `decodeAudioData`, and fails with the file and line, like `scripts/check-css.mjs` does for CSS. It runs with `npm test`. The stems engine (`lib/stems`) uses only WebGPU and decodes through `decode()`.

### 5. Checks

- **Goldens, before the engine is built.** Fixture projects made in the test (sine, noise and click sources; offsets inside the source, gain, pan values including 0.25 and −0.8, every fade curve, one EQ, a clip at a non-integer sample position) are rendered by today's export and kept as goldens. After each area moves into the engine the export must stay bit-identical to them.
- **Correctness:** gain, pan, fades and placement match a reference mixer written in plain JS sample math within 1e-6, and the EQ chain matches `eq.js`'s computed curve.

### 6. Known differences, fixed after the move

The move changes nothing audible. Two faults found while mapping are fixed after it, each as its own change with its tests:

- **Pan law.** Playback and export use a `PannerNode` at (x, 0, 1−|x|), whose pan is atan(x / (1 − |x|)) / (π/2), not x; the Inspector's preview used a `StereoPannerNode`. In the move the preview follows the timeline. Then `StereoPannerNode` everywhere, with `migrateProject` (a new project version) converting saved values by that formula, so existing projects sound the same; a test renders both against each other. Done (2026-12-03): project version 3; migrated, every golden clip stays within 1e-7 of its render before (`PanMigration.integration.test.js` checks mono and stereo sources).
- **Fades after a seek.** `Volume.setGain` filters the curve's points with a timeline time against clip times, schedules the rest with the original start and length, and a start in the past is clamped to now: playing from inside a fade is wrong. The fix starts with a reference-mixer test that plays from inside a fade-in and a fade-out, for each curve. Done (2026-12-03): `setGain(clipZero, from)` takes the context time of the clip's time 0 and where playback starts in the clip; a curve under way goes on from its value there, along the same line to its next point, then the rest of the curve, so it is the same function. A change to a playing clip schedules its fades again from where it is, with the time 0 it started with. Renders from the start are unchanged (the goldens are identical).

### 7. Later, behind the same interface

None of these changes a caller:

- **The audio clock becomes the master.** `play()` waits until the sources of the first seconds are ready, then schedules every clip from one start time T0 = `currentTime` + a short lookahead; `MasterClock` reads its time from `AudioContext.currentTime` (and `getOutputTimestamp()`, to show the picture of what is heard), not from `requestAnimationFrame`; the video follows the audio. The first slice is built (see Measured): the clock follows the time heard and the video starts with the sound; waiting for the first seconds' sources is not.
- **Streaming sources:** an `AudioWorklet` reads a ring buffer in a `SharedArrayBuffer` (the page is cross-origin isolated), filled by a worker that reads OPFS. Memory no longer grows with project length; `source()` reads the stored peaks.
- **DSP in WASM:** dynamics (compressor, limiter, gate, de-esser) and meters (LUFS, true peak), the same in every browser, as new insert types and tap kinds.
- **Our own resampler**, so sources at other rates sound the same in every browser.
- **Buses and sends:** new `buses` entries and `output` or `sends` values.
- **Automation:** lanes the mixer reads itself (ADR 027).
- **Latency:** only Master's limiter has any; the time heard and the export count it, and no path is compensated (ADR 028).

## Plan

1. Golden renders of today's export (section 5).
2. The engine on today's nodes (`Buffer`, `Volume`, `Pan`, `eq.js`), moved in area by area, the app working and the goldens identical after each: export (`renderOffline`), timeline playback (`setMix`, transport), Inspector previews, library player, decoding; then the rule's test. No audible change.
3. Pan law, then fades after a seek (section 6).
4. Reference-mixer and EQ tests (section 5).
5. A benchmark (manual), results in `docs/bench/audio-engine.md`. Done (2026-12-03): memory grows by 92 MB per 4-minute stereo stem and the audio thread falls behind between 40 and 80 clips with an EQ.

## Built (2026-12-03)

Steps 1 and 2 of the plan are done; the goldens stayed bit-identical after each area.

- **Goldens per clip.** The browser sums three or more clips in an order that changes between renders (1 ulp apart), so each clip is kept alone, bit for bit, and the whole mix is checked against the sum of its clips within 1e-6 (`tests/integration/MixGoldens.integration.test.js`).
- **Native summing is not bit-deterministic.** What reaches a node input from several connections is added in an order Chrome does not keep (connection order varies), so a mix of three or more sources can differ by an ulp from one render to the next. A bit-exact mix needs our own summing, in a worklet, later.
- **The module:** `lib/audio/engine/` (`Engine.js`, `graph.js`: `wireClip` and `startClip` for playback, export and audition; `renderOffline.js`, `decode.js`, `context.js`), one instance in `services/audioEngine.js`. `Audio`, `Ctx` and `renderMix` are gone; `TracksController` sends `mix(project)`, `TrackPresenter` sends its preview (`setPreview(clipId, clipMix(clip))`), `ClipPreview` uses `audition`, `PlaybackCommands` drives the transport.
- **`source(clipId)`** returns `{ waveform, status }`; `status` is per clip (`loading`, `ready`, `error`, with a version that counts new audio). Underruns come with the benchmark's probe.
- **One context, never suspended.** Pausing stops the clips instead of suspending the context, which would silence the audition and the library's player. So that every clip of a play still starts together, they are scheduled from one time, `currentTime` + 80 ms, where they used to wait for the context to resume. A clip whose audio is ready only after that time does not start late on its own: every clip starts again together from a new start time, where the timeline is then.
- **Whole frames.** The engine turns seconds into frames once, to the nearest (`toFrames`: round(seconds × rate)): a clip's start, the region it plays (cropped from round(start × rate) to round(end × rate)) and where playback starts. From there it counts in frames: the play's start time is on a frame, its origin is a whole frame, and every time handed to Web Audio is one division of whole frames. A clip plays its whole audio: its length is no longer rounded to 0.01 s, and a region's end found as offset + duration can no longer lose a sample to floating point. A clip no longer starts between two samples.
- **Changed on purpose:** the Inspector's preview has the timeline's pan law (`PannerNode`); a play started while a clip is being dragged hears it where it was (it used to follow the drag); a clip whose audio arrives after a pause no longer starts.
- **The library's player** plays its `<audio>` element; its bars read `tap(element, 'bands')`, which routes the element through the engine's context the first time (`media.js`, internal). `tap()` is the only way to measure what plays: a clip's `'spectrum'`, an element's `'bands'`; no analyser outside the engine's API. `playFile` waits until the player needs more of the engine.

## Measured (2026-12-04)

- **Fewer nodes.** An analyser only while a `tap()` reads the spectrum, no filter for a flat band and no EQ nodes at all when nothing shapes the sound, muted clips out of the graph: a clip without EQ went from 7 nodes to 4, with an EQ from 11 to 8. The export of 20 clips with EQ went from 3.7× to 4.6× real time; 80 clips with EQ now play with 1 late second in 60 (52 before). Each node still costs about 3 µs per 128-frame block, mostly the node's own overhead: the next step on CPU is not more of these fixes but a single mixing worklet. Voice management was dropped: Chrome already skips most of the work of silent nodes (40 spread clips cost about what 8 playing ones do).
- **Overload is reported.** `status.playback` says each second whether the audio clock fell behind the wall clock or the browser reported glitches (`playoutStats`), and by how much, so the UI can say it.
- **A master bus**, in playback and in the export, and `tap('master', 'capture')`, which records it (`capture-worklet.js`) with the context frame of each block and the timeline frame it played.
- **Realtime null test** (`RealtimeNull.integration.test.js`): playing from 0, from inside a fade, after a loop's wrap, with a gain changed while playing and right after an import (audio late), the recording matches `renderOffline` from the same point within one float32 bit (−175 to −178 dB), at the offset the engine reports. Headless Chromium plays to a fake device: this checks the realtime graph, not a real output's timing.
- **Clicks at clip edges** (`EdgeClicks.integration.test.js`): a clip cut away from a zero crossing, without fades, steps by the full sample there (−13.5 dBFS for a 0.3 sine at its peak, 12 times its steepest slope). Whether to add micro-fades is open.
- **A/V sync** (`AvSync.integration.test.js`), started as `PlaybackCommands` starts them: the sound comes 135–198 ms after the picture in headless Chromium, steady over a minute. The video starts at once, the audio after its lookahead and the output's latency; nothing makes up for it. To measure on a machine with speakers and a screen; it is what the audio clock as master (section 7) is for.
- **Resampling** (`Resampling.integration.test.js`), 44.1 to 48 kHz: the browser's decoder reaches THD+N −90 to −67 dB (worst at 20 kHz, image at −71 dB); the stems' resampler (julius' windowed sinc) about −89 dB up to 10 kHz and −102 to −123 dB of image below 15 kHz, but −65 dB at 20 kHz (its cutoff is 20.8 kHz). Neither reaches the −120 dB of a pro resampler.
- **Other browsers** (`GoldensAcrossBrowsers.integration.test.js`, manual): Firefox renders every golden clip without EQ within 6e-8 of Chromium (one float32 bit). The noise clip with an EQ differed by 1.4e-2 (5.5e-3 with the edge fades), all of it just after the clip ends: see the EQ below. WebKit was not run: on this Fedora machine it lacks Ubuntu's libicu74 and libjpeg-turbo8.
- **The EQ across browsers** (`EqAcrossBrowsers.integration.test.js`, manual): each band type alone (peaks, shelves, notch, cuts at 12, 24 and 48 dB per octave, a resonant cut) and the goldens' EQ, through the engine's chain. In Chromium and in Firefox the response of an impulse matches `eq.js`'s curve within 0.06 dB (FFT resolution at the low end) and `getFrequencyResponse()` matches it exactly; an impulse right after the parameters are set equals one a second later (no smoothing); Firefox's impulse responses equal Chromium's sample by sample within 6e-6. The formulas are the same and are `eq.js`'s (the Audio EQ Cookbook, Web Audio's). The difference is the tail: when a clip's source ends, Chromium stops its filters at the end of that render quantum, cutting the ringing to zero (a small click, about −52 dBFS on that clip), while Firefox lets it ring out, as the filter itself does. Our own mixer should keep `eq.js`'s formulas and let the tail ring.

## Edges, transport and sync (2026-12-04)

- **Edge fades.** Every clip edge whose own fade is shorter than 4 ms gets a 4 ms equal-power fade (a clip under 8 ms, half its length on each side; when the fades would overlap, the longer one gives way). It is a playback property: the project keeps one switch, `edgeFades` (on by default; version 4, saved projects get it on), changed by `project.setEdgeFades`; the mix carries it as `edgeFade` (seconds), so playback, previews and the export apply it alike (`withEdgeFades` in `project/fades.js`, also used by the reference mixer). Every fade curve has at least 16 points, so a fade of a few milliseconds keeps its shape. The clip cut at a peak that stepped by −13.5 dBFS (C3) now has no step above the signal's slope; with the switch off the steps come back.
- **Transport declick.** The timeline's clips reach the master through a transport bus. A start inside the timeline fades it in over 4 ms at T0, and so does an export of a range that starts inside it; a pause, stop or seek while playing fades it out over 4 ms, starting 20 ms after `currentTime`, from the transport's level as the engine computes it, and the clips stop as it ends (see the findings below). A start at a peak (−13.5 dBFS step) and a pause (−18 dBFS) now show no step.
- **A/V sync.** The engine's `heardTime()` is the timeline time at the speakers (`getOutputTimestamp()`, which counts the output's latency), null until the play's first frame is heard. `MasterClock` follows it instead of counting animation frames: nothing moves before the sound, and it starts the video with the first sound heard (the commands no longer start it). Measured headed, on this machine's real output, through the app's transport (three runs, at the start, after a seek, after a minute): before, the sound came 96 to 193 ms after the picture; after, between 35 ms before and 15 ms after (mean −8 ms), within EBU R37 (40 ms early, 60 late). What is left is the video element's own start and the clock's step correction (50 ms, every 500 ms).

## Web Audio findings

What the engine had to work around, for the mixer that replaces it:

- **Native summing is not bit-deterministic** (above): three or more inputs to a node are added in an order that changes between renders.
- **The audio thread is ahead of `currentTime`.** Automation that starts at `currentTime` is already in the past when the audio thread reads it: a 4 ms fade-out there jumped to zero. A stop's fade starts 20 ms after `currentTime`; a play starts 80 ms after it.
- **`cancelAndHoldAtTime` jumps in Chrome.** Held after a ramp that had ended, the level jumped instead of holding: the engine computes the transport's level itself, cancels and sets it.
- **Chrome cuts a filter's tail** when the source before it ends, at the end of that render quantum; Firefox lets it ring (the EQ above).
- **A start a rounding error past a frame** is snapped by Chrome to that frame; the engine now places every start on a whole frame itself.

## Consequences

- One place knows Web Audio: an AudioWorklet, WASM or streaming engine replaces it without touching presenters, the Inspector or the export.
- Presenters lose their `Audio` objects; they hold no nodes and no audio state.
- The mix is one more data shape to keep in step with the project, through one pure selector, tested without a browser.
- The export and the preview can no longer drift from playback: they share the builder.
- Previews become data, so an agent could use them too (try a change before committing it).
- Goldens are tied to the browser that rendered them (its biquads and resampler): a new Chromium in the integration suite can mean recording them again, after listening.

## Alternatives considered

- **Stay as is:** no work now, but every engine change (streaming, worklet DSP) touches four node builders and every presenter that drives them, and the Inspector's preview already differs from playback (pan law, no fades).
- **A full WASM engine now, like openDAW:** the whole mix in one AudioWorklet, deterministic and ready for streaming. But it rewrites all DSP before we know where native nodes fall short. The benchmark says when it pays; the boundary lets us do it one part at a time.
