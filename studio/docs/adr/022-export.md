# ADR 022 — Export

## Status

Proposed (2026-12-04). Built (2026-12-05) in the engine and the export service: the presets and formats, the stems, the report and Match target. Still to build: the dialog and its job in the status bar (another session wires them to `exportAudio`, `PRESETS` and `matchTarget`), Montage's Whole programme and Each song, FLAC and MP3. Builds on ADR 010 (export in the browser), ADR 015 (`renderOffline`), ADR 016 §7 (the export runs the mixer's module in a worker), ADR 018 (Song, Montage, Master) and ADR 028 (buses).

## Context

The export writes one WAV, or an MP4 with the video. Delivering audio means more: stems for a remix, each song of a programme apart, and specs (format, rate, bit depth, loudness target, true peak) that differ by destination.

## Decision

### 1. One dialog, with presets

- **What:** in Song, the **Mix** or the **Stems**; in Montage, the **Whole programme** or **Each song** (cut at the song boundaries; markers or a CUE file in Advanced).
- **Range:** all, or the selection or loop; the caller passes it.
- **Presets** are data (`lib/export/presets.js`): a format, and what a file must meet. A preset never changes the audio beyond its format.

| Preset    | Format                                      | Must meet                             |
| --------- | ------------------------------------------- | ------------------------------------- |
| Streaming | WAV 24-bit, 48 kHz                          | −14 LUFS ± 1 LU, −1 dBTP              |
| CD        | WAV 16-bit, 44.1 kHz                        | —                                     |
| Broadcast | WAV 24-bit, 48 kHz                          | −23 LUFS ± 0.5 LU (EBU R128), −1 dBTP |
| Archive   | WAV 32-bit float, 48 kHz, as rendered       | —                                     |
| Custom    | 32-bit float, 24 or 16 bits; 48 or 44.1 kHz | —                                     |

### 2. Stems

- **One per bus that goes straight to Master**, by its output or a send (returns included), and **Direct** for the clips that do. A bus muted, left out by a solo or fed by nothing has none: no silent file.
- A stem is its bus's signal as Master gets it (after its fader and mute), with everything that feeds it. **Together they are Master's input**, Master's chain off (6e-8 apart at most, float32 rounding, with nested buses, sends and a return).
- By default stems leave without Master's chain. With `masterChain` each passes through Master's chain alone (effects, limiter, fader and balance): a limiter then acts on each stem, not on the mix, and they no longer add up to it.
- **One pass each:** the pass plays only the clips that reach its stem, and sends every other route into Master to a bus never heard. No change to the module, Master's chain per stem comes free, and memory stays a mix's. It costs a second render of a clip that reaches two stems (a send to a return), and a worker started per stem.

### 3. Formats

- **WAV:** 32-bit float, the render's own bits; 24 and 16-bit PCM with TPDF dither whenever the depth is below float: ±1 LSB, the difference of two uniform draws from our generator (mulberry32), one per channel, seeded from the file's name, so an export is the same bytes every time; rounded and held within full scale.
- **44.1 kHz:** the 48 kHz render through the import's resampler (r8brain-free-src, ADR 016), then dithered: round(n × 44100 / 48000) frames, the first aligned with the render's first.
- A file over 4 GB is refused before anything renders: a WAV's sizes are 32-bit.
- MP4 with the video as before, from the same pieces. FLAC and MP3 later, with encoders in WASM.

### 4. A report, not hidden fixes

- Each file: integrated loudness, loudness range and true peak, measured by the module on the 48 kHz render the file is made from (the meter is defined at 48 kHz; `measuredAt` says so for a 44.1 kHz file); the peak of the samples written, after resampling and dither; its length; the samples over full scale.
- Against the preset, read as shown (to a tenth): **too loud**, **too quiet**, **true peak over**, and **clipped** (a PCM file's samples over full scale). A stem is held to the true peak and full scale only: the loudness target is the mix's.
- Nothing is corrected silently: the fix offered is **Match target** on Master.

### 5. Match target (ADR 018 §5b)

- `matchTarget(mix, { target, range })` finds the gain into Master's limiter (on, its ceiling kept) that brings the range's integrated loudness to the target: it measures the range with the limiter off, then on at a gain, corrected by the difference (divided by the slope of the last two measures once there are two), until within 0.1 LU or 6 measures.
- **Bounds:** the limiter's gain (−12 to +24 dB), and its reduction, the loudness it takes away (off, plus the gain, minus on), at most 6 LU by default. Past either it stops: `reached: false`, why, and the closest it came within the reduction allowed.
- It runs in the export's worker and can be stopped. It never changes the project: applying it is the caller's `bus.setInsert` on Master's limiter (on, gain), one undo step.

### 6. In the background

`exportAudio` is a job: file after file, a piece at a time, written to OPFS as it comes (the next piece renders while the last is written), with progress per file and overall. A signal stops it; stopped or failed, at any stage, it leaves no file. Files are offered together, each with its URL and report, not zipped: an hour of stems is over 4 GB.

### 7. Measured

- **Archive** is `renderOffline`'s bits, and a live capture's; **24 and 16 bits** within 1.5 LSB of the render (TPDF's ±1 plus rounding's ½: 4.2% of samples over 1 LSB, as theory says), the error's mean 0 and variance 1/4 LSB², no harmonic of a 2.5 LSB sine (rounding alone leaves its 3rd 34 dB over the dithered floor), the same bytes twice, read by the browsers as written.
- **48 → 44.1 kHz** passes C4: THD+N ≤ −150 dB, flat within 1e-6 dB to 20 kHz, nothing above 22.05 kHz louder than −154 dB; an impulse lands on its frame, symmetric.
- **The report** gives `measure()`'s numbers on the same range, the mix's and a stem's; each reason triggers on a file made for it.
- **Match target:** a quiet song to −14.00 LUFS in 3 measures, a loud one to −23.00 in 1, both at most −1.0 dBTP; a dynamic one stops at 6.0 LU of reduction, at −20 LUFS.
- **Speed and memory** (Ryzen 7 7840HS, Chromium, an hour of song with 4 buses, Streaming; docs/bench/export.md): rendered alone 134× real time, the mix exported 127×, its 4 stems 46× (4.15 GB); the renderer's memory flat, 275 to 304 MB as each export ends. Dither runs at 5 ms per second of stereo on the page, and sets the stems' pace.
- Chromium and Firefox give the same files.

## Consequences

- The engine renders a stem (`renderPieces` with `target` and `masterChain`) and gives Master's meter over what it rendered (`onLoudness`).
- The edge rule fades an export's last 4 ms whatever still sounds there, a bus's tail included, so each stem fades as the mix does.
- The preset's target is the same number as Master's target, so a project mastered for streaming exports in spec without changes.

## Alternatives considered

- **Normalizing on export:** the file would differ from what was heard and checked in the mix.
- **A dialog per kind of export:** the same choices spread over several places.
- **Stems in one pass:** each file read once, but the module would need an output per stem and a Master chain per stem (a new ABI); a pass per stem plays only its own clips, so it costs little more.
- **A zip of the stems:** a store-only writer is simple, but an hour of stems passes 4 GB and needs ZIP64.
