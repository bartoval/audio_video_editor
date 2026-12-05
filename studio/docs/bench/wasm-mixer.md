# Spike: one mixing worklet in C++ → WASM (ADR 016, stage 1)

Results of 2026-12-04. Machine and browser as `docs/bench/audio-engine.md`: AMD Ryzen 7 7840HS (16 threads), Fedora, Google Chrome 160.0.8187.0 canary. Native rows: that file's "after B2" runs (export × real time → µs per clip per 128-frame block).

## Build

- wasi-sdk 34 (clang 23), pinned with its SHA-256 in `dsp/build.mjs`, fetched to `~/.cache/wasi-sdk`. `npm run build:dsp`; `npm run build:dsp -- native` for the native build; its tests run with `npm test`.
- `--target=wasm32 -std=c++20 -O2 -msimd128 -ffp-contract=off -fno-math-errno -fno-exceptions -fno-rtti -matomics -mbulk-memory -nostdlib -fvisibility=hidden`, linked `--no-entry --import-memory --shared-memory --initial-memory=8MB --max-memory=4GB --strip-all`. `-fno-math-errno` lets `sqrt` be the instruction; atomics and bulk memory are what `--shared-memory` needs; `-nostdlib`: no libc, no WASI (memset/memcpy are the module's own).
- Module: **13.8 KB**, one import (`env.memory`, shared), no WASI. Its own sin/cos/exp (fdlibm kernels, IEEE operations only).

## Correctness (Node, `dsp/tests/mixer.test.js`, 28 tests)

- Gain, pan (mono and stereo), placement on whole frames, clips starting and ending inside a block: within 1e-6 of `tests/integration/referenceMixer.js` (linear fades, edge fades off, where its sampled curves are exact).
- Fades from their formulas (every curve, 4 ms edge fades, from 0 and from inside with the declick): within 1e-6 of the reference's math with the formulas. **Against the reference as it is, up to 7.4e-4**: today's fades are 100 points per second joined by straight lines (16 for a 4 ms edge fade); the module computes the curve. A change to decide in the ADR.
- EQ: impulse responses of every band type, cuts at 12/24/48 dB with and without resonance, against `eq.js`'s curves: worst 1.1e-5 dB.
- Tails: a resonant EQ (peak +24 dB Q 18, 48 dB low-pass Q 4) rings 3.9 s after a 1000-frame source; released when its state and output are below 1e-10 (−200 dBFS); a double-precision run of the same filters stays below 1.2e-10 after that point. States below 1e-30 are set to 0 each block, so denormals never occur.

## Determinism

The fixture (8 clips: mono and stereo, every curve, every band type and slope, mid-block starts, tails; 8 s from 0 and 4 s from 1.5 s) renders to the same bytes in Node 24.22, Chromium 156, Firefox 159 and the native build (g++ 16, x86-64, `-O2 -ffp-contract=off`): 0 of 768,000 samples differ. Not run: WebKit (Playwright's build lacks host libraries here), ASan/UBSan (the system has no libasan/libubsan).

## Cost offline (one Worker, 240 s, every clip its own 2 MB ring in memory)

| Profile | EQ  | Clips | Native µs per clip per block | WASM µs per clip per block | WASM × real time |
| ------- | --- | ----- | ---------------------------- | -------------------------- | ---------------- |
| worst   | yes | 20    | 29.0                         | 1.79                       | 74.5×            |
| worst   | no  | 20    | 11.7                         | 0.34                       | 395×             |
| worst   | yes | 40    | —                            | 1.83                       | 36.4×            |
| worst   | no  | 40    | —                            | 0.35                       | 192×             |
| worst   | yes | 80    | 30.3                         | 1.83                       | 18.3×            |
| worst   | no  | 80    | 11.9                         | 0.37                       | 90.5×            |
| worst   | yes | 160   | (not run: 14.7 GB)           | 1.77                       | 9.4×             |
| worst   | no  | 160   |                              | 0.36                       | 46.3×            |
| worst   | yes | 320   | (not run: 29.5 GB)           | 1.73                       | 4.8×             |
| worst   | no  | 320   |                              | 0.35                       | 23.7×            |
| spread  | yes | 40    | 264 µs per block             | 10.6 µs per block          | 251×             |
| spread  | no  | 40    | 140 µs per block             | 1.8 µs per block           | 1477×            |

## Cost on the audio thread (60 s, the benchmark's probe)

Busy: time in `process()` over the block's 2.67 ms, measured with `Date.now()` (the worklet scope has no `performance.now()`), so 1 ms steps averaged over each second. Producer: a Worker writing every ring ahead of the published playhead.

| Run                    | Profile | EQ  | Clips | Late seconds | Behind | Busy mean | Busy worst second | Underruns | Producer ms per s |
| ---------------------- | ------- | --- | ----- | ------------ | ------ | --------- | ----------------- | --------- | ----------------- |
| native (after B2)      | worst   | yes | 80    | 1 of 60      | 18 ms  |           |                   |           |                   |
| WASM, audio in memory  | worst   | yes | 80    | 0 of 58      | 5 ms   | 7.2%      | 8.2%              | 0         |                   |
| WASM, producer         | worst   | yes | 80    | 0 of 58      | 4 ms   | 6.8%      | 8.2%              | 0         | 6.3               |
| WASM, producer         | worst   | yes | 160   | 0 of 58      | 5 ms   | 12.5%     | 13.7%             | 0         | 11.4              |
| WASM, producer         | worst   | yes | 320   | 0 of 58      | 4 ms   | 22.3%     | 25.1%             | 0         | 22.9              |
| WASM, producer         | spread  | yes | 40    | 0 of 58      | 6 ms   | 0.9%      | 2.0%              | 0         | 1.8               |
| WASM, producer, headed | worst   | yes | 80    | 0 of 58      | 6 ms   | 6.5%      | 7.9%              | 0         | 6.7               |
| WASM, producer, headed | worst   | yes | 320   | 0 of 58      | 5 ms   | 23.9%     | 26.8%             | 0         | 21.2              |

Every run, headless and headed, with and without EQ, audio in memory or from the producer: 0 late seconds, 0 underruns. All rows came from the spike's own benchmark page (headed runs played at −34 dB: 320 clips summed would be loud); it drove the spike's stand-in rings and went with them in stage 3, whose benchmark runs through the app's engine (`audio-engine.md`).

## Shared memory

The module's own memory, imported as shared, worked as is: the rings live in it, the C++ reads the producer's count with an acquire load and publishes the playhead with a release store; the producer Worker and the page write the same memory through `memory.buffer`. Only one instance may run code on that memory (each instance has its own stack pointer at the same address): the worklet's. The shared `WebAssembly.Memory` and the module bytes travel in `processorOptions`; synchronous compilation in the constructor took about 2 ms.
