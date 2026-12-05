# Export benchmark

What the export of ADR 022 costs: an hour of song with four buses, each a 60-second source played over and over, rendered alone (the engine's pieces dropped), then exported as its mix and as its four stems in the Streaming preset (24-bit, 48 kHz, dithered). Run it with `node tools/bench/run-export-bench.mjs [--minutes 60] [--stems 4]` (the dev server on :8081).

**Machine:** AMD Ryzen 7 7840HS (16 threads), 32 GB RAM, Fedora, Linux 7.3.6. **Browser:** Chromium 156, headless. 2026-12-05.

| Step         | Time   | Speed | Renderer memory: start → end | Page JS heap: start → end |
| ------------ | ------ | ----- | ---------------------------- | ------------------------- |
| render alone | 26.8 s | 134×  | 280 → 395 MB (most 410)      | 21 → 8 MB (most 159)      |
| mix          | 28.4 s | 127×  | 444 → 304 MB (most 444)      | 13 → 17 MB (most 24)      |
| 4 stems      | 77.7 s | 46×   | 287 → 275 MB (most 287)      | 15 → 20 MB (most 25)      |

- The renderer's memory is its resident memory, its workers included, sampled each second. It does not grow with the length exported: what rises while the pieces are only dropped is garbage, collected later.
- 4.15 GB of stems were written. Each stem is a render of its own (its bus's clips only) and a file dithered on the page, at about 5 ms per second of stereo: the dither, not the render, sets the stems' pace.
- The next piece renders while the last is written: on two minutes of the same song, that took the mix from 82× to 129× and the stems from 28× to 42×.
