# ADR 004 — Canvas for waveform rendering (no SVG)

## Status

Accepted. Updated 2026-12-02: the Web Worker tile service was replaced by the `ui/waveform` component and stored peaks.

## Context

Each audio track displays a waveform that must:

- Render thousands of data points per visible region
- Redraw on zoom, scroll, and resize at 60fps
- Support multiple tracks visible simultaneously (10+ tracks common)
- Stay responsive during playback (RAF loop already running)

SVG would create thousands of DOM elements per track, causing layout thrashing and high memory usage. At typical zoom levels a single track waveform has 2000-5000 visible sample points.

## Decision

Render waveforms on `<canvas>` with `createWaveform` (`src/ui/waveform`). A waveform is split into canvas tiles that are drawn only near the viewport (IntersectionObserver); each tile reads its time range from a `WaveformSource` as min/max columns. Peaks are computed once per audio file and stored in IndexedDB (`services/local/WaveformPeaks`), so drawing never decodes audio again.

## Consequences

- Consistent 60fps rendering regardless of zoom level or track count
- Memory efficient — off-screen tiles release their pixels
- No DOM elements per sample point — zero layout cost
- The look comes from CSS custom properties, so every waveform (timeline, Inspector, SuperZoom, mini player) shares one component
- Canvas content is not accessible to screen readers (mitigated with `aria-label` / slider roles on the waveform element)
- Pixel-level drawing requires manual hit testing for interactions (handled by track controllers)
