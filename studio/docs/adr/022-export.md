# ADR 022 — Export

## Status

Proposed (2026-12-04). Builds on ADR 010 (export in the browser), ADR 015 (`renderOffline`), ADR 016 §7 (the export runs the mixer's module in a worker) and ADR 018 (Song, Montage, Master).

## Context

The export writes one WAV, or an MP4 with the video. Delivering audio means more: stems for a remix, each song of a programme apart, and specs (format, rate, bit depth, loudness target, true peak) that differ by destination.

## Decision

### 1. One dialog, with presets

- **What:** in Song, the **Mix** or the **Stems** (one file per bus); in Montage, the **Whole programme** or **Each song** (cut at the song boundaries; markers or a CUE file in Advanced).
- **Range:** all, or the selection or loop.
- **Presets:**

| Preset | Format | Loudness |
|---|---|---|
| Streaming | WAV 24-bit, 48 kHz | target −14 LUFS, −1 dBTP |
| CD | WAV 16-bit, 44.1 kHz, dither | — |
| Broadcast | WAV 24-bit, 48 kHz | −23 LUFS (EBU R128) |
| Archive | WAV 32-bit float | no processing |
| Custom | format, rate, bit depth, dither (Advanced) | |

- Stems leave without the Master chain by default (Advanced can include it).
- Dither turns on by itself when the bit depth goes down.

### 2. A report, not hidden fixes

After the export each file lists its integrated loudness, true peak and length against the preset; a file out of spec carries an icon and the reason. Nothing is corrected silently: the fix is **Match target** on Master (ADR 018).

### 3. In the background

The export runs as a job (ADR 010) with its progress in the status bar; work goes on meanwhile.

### 4. Formats

WAV first. FLAC and MP3 later, with encoders in WASM.

## Consequences

- `renderOffline` renders a bus alone (stems) and a time range (each song), and the loudness meter of ADR 018 measures each file.
- The preset's target is the same number as Master's target, so a project mastered for streaming exports in spec without changes.

## Alternatives considered

- **Normalizing on export:** the file would differ from what was heard and checked in the mix.
- **A dialog per kind of export:** the same choices spread over several places.
