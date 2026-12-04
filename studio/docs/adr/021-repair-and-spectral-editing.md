# ADR 021 — Repair and spectral editing

## Status

Proposed (2026-12-04). Builds on ADR 017 (ranges) and ADR 019 (takes).

Requested by users: improving recorded voice (noise, room, clicks, hum). After the level-1 effects; ML models on the stems' path (WebGPU engine, local helper); results arrive as takes (ADR 019).

## Context

Restoring a source means removing noise, clicks, hum and single events (a cough, a phone, a chair), as iZotope RX does: process, listen, keep. Done as live effects, these would cost CPU on every play and differ between previews and exports.

## Decision

### 1. A repair is a process that adds takes

- The Inspector's **Repair** section runs offline processes on the clip: **Remove noise**, **Remove clicks**, **Remove hum** (50 or 60 Hz and its harmonics); de-reverb and others later.
- Each run adds takes (ADR 019), heard at once from the take stack: Enter keeps, Esc restores. The original stays a take.
- With a range selected (ADR 017), the result is used only in the range (`clip.setTakeInRange`).
- Processes run in a worker (WASM where needed), never on the audio thread.

### 2. The spectral editor

- A **Spectral** tab next to the Mixer in the Song section's drawer: the selected clip's spectrogram (time across, frequency up), as wide as the timeline and aligned with its playhead.
- A rectangle in time and frequency is selected; **Attenuate** (by a number of dB) or **Remove** (rebuilt from around it) adds a take, like any repair.
- The analysis and the rebuild are an STFT in a worker. Lasso and harmonic selection come later, in Advanced.

## Consequences

- One rule for every repair: it is a take, so it is heard, compared loudness-matched and undone like the others.
- Repairs cost storage, not playback CPU; the Inspector shows each take's size.

## Alternatives considered

- **Live repair effects:** CPU on every play, and slow, look-ahead processes (de-click, spectral rebuild) do not fit a real-time chain.
- **Destructive processing with undo:** loses the original after one undo too many, and two results cannot be compared.
