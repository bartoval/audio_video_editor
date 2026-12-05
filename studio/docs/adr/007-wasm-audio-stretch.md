# ADR 007 — WASM for audio time-stretching

## Status

Accepted. Updated 2026-12-02: the server-side fallback was removed; stretching is browser-only.

## Context

Time-stretching (changing audio duration without affecting pitch) is a core DAW feature. The options are:

1. **Server-side FFmpeg** — reliable but requires network round-trip, blocks offline use
2. **JavaScript DSP** — possible but slow for real-time on large files
3. **WASM (Rubber Band)** — near-native performance in the browser, works offline

The `rubberband-wasm` library compiles the industry-standard Rubber Band Library to WebAssembly, providing high-quality pitch-preserving time-stretch.

## Decision

Use `rubberband-wasm` (3.3.0's build, vendored in `public/` with its license) as the only time-stretch engine, running in Web Workers to avoid blocking the main thread. Stretched results are stored on the device as derived audio, a cache keyed by audio, region, stretch and pitch (ADR 008); the export, in the browser (ADR 010), plays the same renders, made again from the region when missing. Clips longer than `AUDIO.MAX_DURATION_WASM` (900 seconds) are rejected with a message asking to split them first.

## Consequences

- Time-stretch works fully offline
- Web Workers keep the UI responsive during processing
- Parallel stretch mode splits audio into chunks across multiple workers with crossfade for faster processing
- ~2MB additional bundle size for the WASM binary
- One code path to maintain; clips over 15 minutes must be split before stretching
