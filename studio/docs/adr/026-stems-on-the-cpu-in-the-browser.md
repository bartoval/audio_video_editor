# ADR 026 — Stems on the CPU in the browser

## Status

Accepted (2026-12-05), built. Revisits ADR 010 (section on stems without WebGPU) and ADR 013 (stems on the local helper, no longer offered by Studio).

## Context

Stems ran on SCNet-large (ADR 011): on WebGPU in the browser, or on the CPU or CUDA in the local helper (ADR 013). Without WebGPU (most of Linux by default, Firefox outside Windows and Apple Silicon) and without the helper running, a song could not be separated. SCNet on the CPU does not fit the browser: it peaks at 6.4 GB per 20 s chunk, beyond 32-bit WebAssembly.

openDAW separates on the CPU in the browser with a smaller model: HT Demucs v4 exported to ONNX, run by onnxruntime-web.

## Decision

Two engines, both in the browser, and the app picks one: the **GPU** (SCNet, as before) when WebGPU is there, otherwise the **CPU** (HT Demucs). There is no choice to make: with a GPU, the CPU is only slower and separates worse. The local helper is no longer an engine.

- **Model:** HT Demucs v4, ONNX export `smank/htdemucs-onnx` (MIT), 304 MB, pinned to a commit and checked against its SHA-256, stored like SCNet's (ADR 010, section 6). Same four stems in the same order. Whether a model is on the device is told by its size, so the dialog opens without reading 385 MB; loading checks the hash and downloads again on a mismatch.
- **Runtime:** `onnxruntime-web` 1.31.1 on WebAssembly with threads (the page is cross-origin isolated for the mixer) in its own worker, `demucs.worker.js`, which answers the same messages as SCNet's engine worker (`chunkPort.js`: one chunk at a time, `{ id, input, frames }` to `{ id, stems }`). `separate.worker.js` and `stems.js` serve both engines. onnxruntime's module is loaded from its own file (`wasmPaths.mjs`): its threads start from that file, while from the worker's bundle each thread would run the worker again.
- **Threads:** every core but one, up to 8. On a 16-core CPU, per 7.8 s segment: 5.3 s with 4 threads, 3.4 s with 8, 3.6 s with 15.
- **Chunking:** demucs' own: segments of the training length (7.8 s), a quarter of overlap, triangular weights, the last segment aligned to the end of the track, a shorter track padded with zeros. `separate.js` does it for both models (a chunk is a spectrum for SCNet, a waveform for HT Demucs), with the same normalization and the same resampling to 44.1 kHz and back.
- **Memory:** the CPU engine peaks at about 1.6 GB and stops after each song.
- **What the user sees:** the stems dialog shows only while the engine's model is not on the device: it says how big the download is and, on the CPU, warns in yellow that it is slower and a little less clean. Afterwards Stems starts at once (undo brings the song back). The song's row then shows two phases: the model's download (megabytes), then the separation (percent). Without WebGPU, the status bar's GPU note is a yellow warning too.

## Consequences

- **Quality:** lower than SCNet-large (MUSDB18-HQ mean SDR about 9.0 against 9.7). The dialog says so on the CPU, and that it is slower.
- **Speed:** about 2.3 minutes for a 4-minute song with 8 threads (measured per segment); on a 4-core laptop, about as long as the song (estimated from the 4-thread run).
- **Size:** the runtime's WebAssembly (15 MB, 3.9 MB compressed) in the build, precached by the service worker with the other build files; 304 MB on disk once the CPU is used.
- **Server:** Studio no longer calls the helper's stems endpoint; the helper then left the repository (ADR 013).
