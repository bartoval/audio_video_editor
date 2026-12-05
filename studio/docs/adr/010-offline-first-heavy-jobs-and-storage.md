# ADR 010 — No server: everything runs in the browser

## Status

Accepted (2026-12-02); steps 1 and 3 to 7 of the plan are done, step 2 (OPFS for `localMedia`) is open. Supersedes the sync part of ADR 006. Amended by ADR 013: an opt-in local helper for stems without WebGPU and for the agent bridge (section 7). Amended by ADR 026: stems without WebGPU run on the CPU in the browser (HT Demucs). Stems: SCNet-large on a dedicated WebGPU engine, compared with the alternatives (step 3 of the plan).

## Context

ADR 006 made the browser the primary copy of every project, but the Go server still does five things:

- **sync** between devices (workspaces, state, audio, video, chunked uploads, SSE);
- **stem separation** (steammeros, CUDA or CPU);
- **scene detection**;
- **export** (ffmpeg);
- the **agent relay** for MCP (ADR 009).

A project is never shared with another project or device, so sync has no real use. The other features keep an offline user from finishing their work. The goal is an app made only of static files, like openDAW (a web DAW that runs stems with onnxruntime-web and keeps media in OPFS; we take the approach, not the code, which is AGPL).

Storage has two weaknesses:

- **Eviction.** The browser could clear the whole origin when the disk ran low. Fixed on 2026-12-02: the app asks for persistent storage at start (`services/local/Storage.persist()`), and the status bar shows the space used and warns when the data is not persisted.
- **Large blobs in IndexedDB.** `localMedia` keeps whole audio and video files as Blobs inside IndexedDB records, so writing one needs the whole file in memory. Stems, renders, exports and ML models (100–300 MB each) would add more of the same.

## Decision

### 1. No server

Studio is static files (served with COOP/COEP) plus the service worker. Each project lives on one device only. The sync code (`ProjectSync`, `SyncManager`, the `pendingSync` store) and the server's endpoints are removed (step 7, done). What is left of the Go server becomes the opt-in local helper of ADR 013 (stems without WebGPU, agent bridge); Studio never requires it.

### 2. Storage: OPFS for files, IndexedDB for records

| Data                                             | Where                                   | Why                                                                    |
| ------------------------------------------------ | --------------------------------------- | ---------------------------------------------------------------------- |
| Project documents                                | IndexedDB                               | atomic writes, revision check (`writeWorkspace`)                       |
| Media metadata, waveform peaks, video thumbnails | IndexedDB                               | small, looked up by index (`workspaceUuid`)                            |
| Audio and video files, stems, renders            | **OPFS** `media/<workspace>/<id>`       | written in a stream from a worker, read with `getFile()` and `slice()` |
| ML models                                        | **OPFS** `models/<name>/<version>.onnx` | downloaded once, SHA-256 checked                                       |

- The `localMedia` record keeps metadata and the OPFS path instead of `blob`. `getFile()` returns a `File`, so readers (`createObjectURL`, `mp4.js`) keep working.
- **Write order:** file to OPFS first, then the record to IndexedDB. A crash between the two leaves an orphan file, never a record without its file. At start, files with no record are deleted.
- **Migration:** records that still have a `blob` keep working. In the background, each one is copied to OPFS and the `blob` is removed from the record. No `DB_VERSION` change is needed. (Dropped by ADR 016: no compatibility with old data before the first release; audio kept as a blob is neither read nor moved.)
- Writes go through a worker with `createSyncAccessHandle`, which every current browser supports.

### 3. Stems in the browser

- **Model: SCNet-large**, the model steammeros runs today. On the 13 steammeros excerpts with true sources (`tools/sdr.py`, median SDR in dB) it beats htdemucs on every stem: drums 9.20 vs 8.51, bass 11.50 vs 8.74, other 6.80 vs 6.27, vocals 9.14 vs 8.52. Switching to htdemucs would trade quality for an engineering problem.
- **Runtime: a dedicated WebGPU engine for SCNet**, in a worker: our own WGSL kernels (the fused LSTM step, convolutions, GEMM, group norm, activations) and a memory plan that reuses buffers. onnxruntime-web runs the model, but its LSTM kernel is the bottleneck (below) and it holds 7 GB of VRAM per 20 s chunk. A dedicated engine controls both speed and memory, and the app does not ship the ORT runtime. Its design is in ADR 011.
- **Compared against the alternatives** on the same bench (time, peak VRAM, SDR on the 12 excerpts): onnxruntime-web as is, onnxruntime-web with the LSTMs exported as plain ops, and htdemucs. The engine must match the ONNX model's output (the reference, identical to native) before it is measured.
- **Without WebGPU, stems are disabled** for now: no CPU fallback. Most of Linux has no WebGPU by default (also Chrome 160 on the development machine), nor Firefox outside Windows and Apple Silicon. A CPU path can come later.
- **Chunk length** is chosen by SDR against the true sources, not by how close the output is to 20 s chunks: shorter chunks need less memory.
- Stems are written to OPFS as they are produced and added to the library.

### 4. Scene detection in the browser

The Go detector (PySceneDetect's content algorithm on downscaled frames) is ported to `lib/video/scenes.js`. Frames are decoded by WebCodecs through mediabunny (any format it reads). The pixels the resize needs are read from the frame's YUV planes (`VideoFrame.copyTo`, `lib/video/frameRGB.js`), converted to RGB with the frame's matrix and shrunk with OpenCV's fixed-point INTER_LINEAR, ported from the Go code; formats without a known layout (10-bit) are drawn on a canvas. Drawing every frame on a canvas was 5 times slower: it converts the whole frame in software. Progress shows in the status bar. On a 3-minute trailer it finds 79 cuts against the Go detector's 80, 78 at the same frames; the others are at the threshold, where rounding of the color conversion differs from ffmpeg's. Frames are converted on up to three workers (`lib/video/framePool.js`, frames transferred without copy) while the page decodes the next ones; the comparison stays in order on the page. Time without GPU: 3.6 s for that trailer (Go 4.6 s), 5.8 s for 4 minutes of 1080p (Go 6.7 s with 45 s of CPU on 7 cores). On one thread it took 9.3 s and 11.4 s: per core the browser was already faster than ffmpeg, the Go detector won by running on several threads.

### 5. Export in the browser

- The mix is rendered in an `OfflineAudioContext` through the classes playback uses (`Buffer`, `Volume`, `Pan`), so the export sounds like playback: regions, stretch and pitch (the same cached renders), fades, gain, pan.
- **Video + mix:** MP4 written by **mediabunny** (MPL-2.0, loaded only when exporting): the video track is copied as is, from any input it reads (MP4, MOV, MKV, WebM), and the mix is encoded with WebCodecs as AAC, or Opus where there is no AAC encoder (Chrome on Linux), as openDAW does. Writing an MP4 muxer of our own was the alternative; it is the most delicate part of the export.
- **Mix only:** 16-bit WAV, written a second at a time. MP3 is dropped: WebCodecs has no MP3 encoder, and ffmpeg.wasm (≈30 MB, openDAW's choice) is a dependency to add only if it is missed.
- **Library downloads** follow: the file as imported, or WAV decoded in the browser; MP3 conversion is dropped too.
- The file is written to OPFS (`exports/`), played and downloaded from there, and removed when the preview closes. The mix itself is still one buffer in memory (≈230 MB for 10 minutes); rendering it in pieces comes if long projects need it.

### 6. Models

Models are hosted as static files that allow cross-origin reads (CORS), since the app runs cross-origin isolated. Before the first download, the app shows the size and asks. The model is checked against its SHA-256 and kept in OPFS (`lib/stems/model.js`).

The SCNet weights (fp16, 81 MB) are on Hugging Face, `vabar/studio-scnet-large`, with a model card giving the MIT license and the attribution to SCNet's authors; the app's URL is pinned to a commit (`ASSETS.stemsModel`, `VITE_STEMS_MODEL_URL` to override). GitHub releases were the other candidate, but their downloads carry no CORS headers, so a cross-origin-isolated page cannot read them.

### 7. Agent (ADR 009) and stems without WebGPU: the local helper

An MCP client needs an address to connect to, and a browser tab cannot accept connections; machines without WebGPU cannot run the stems engine. Both go to an opt-in local process, decided in ADR 013.

## Spike results (stems, 2026-12-02)

30 s excerpt, RTX 4060 Laptop, Chrome, onnxruntime-web 1.31.1, SCNet-large ported as is (normalization, chunks, STFT 4096/1024 in JavaScript):

|                        | Time for 30 s | Peak memory             |
| ---------------------- | ------------- | ----------------------- |
| Native steammeros, CPU | 27.4 s        | 6.4 GB RAM              |
| Browser, WebGPU        | 153 s         | 7.1 GB VRAM, 9.5 GB RAM |

- **Correctness:** browser stems match the native ones at >100 dB SDR (max difference ≈1e-6).
- **Bottleneck:** 98.6% of GPU time is onnxruntime-web's WebGPU `LstmCell` kernel. It dispatches once per time step (≈4,900 per 10 s chunk) and reaches ≈55 GFLOP/s. The rest of the network takes ≈0.3 s per 10 s chunk, STFT and iSTFT in JavaScript ≈0.6 s.
- **The same LSTMs written as plain ops** (one MatMul for the input projection, then `h·R` and the gates at each step) run 8–26× faster on the same GPU. Projected: ≈12 s for 30 s. Not yet measured on the whole model.
- **10 s chunks** are no faster in total, and their output differs from the 20 s output (SDR 6–22 dB against it). Whether that is worse has to be measured against the true sources.
- **WASM (CPU)** is not measured yet. The native CPU run peaks at 6.4 GB, above the 4 GB of 32-bit WebAssembly, so it is unlikely to work with 20 s chunks.

## Plan

Each step is shipped and verified on its own.

1. ~~Persistent storage and space indicator.~~ Done 2026-12-02.
2. OPFS for `localMedia`: worker writer, records with paths, background migration, orphan cleanup.
3. ~~**SCNet WebGPU engine**, compared with the alternatives (see section 3).~~ Done 2026-12-03 (ADR 011). Steps: weights converted from the ONNX model, kernels checked layer by layer against the ONNX model's intermediate outputs, then time, VRAM and SDR on the 12 excerpts, and chunk length by SDR.
4. ~~Scene detection in the browser.~~ Done 2026-12-03; the server's detector is removed.
5. ~~Export in the browser (WAV, then MP4 with AAC).~~ Done 2026-12-03.
6. ~~Stems in the app: worker, model download, OPFS output.~~ Done 2026-12-03 (ADR 011, step 6): the stems are added to the library. With the local helper running, stems go to it through a stateless endpoint (ADR 013, built 2026-12-03); otherwise WebGPU, otherwise disabled.
7. ~~Remove sync and the server's endpoints except the helper's (ADR 013).~~ Done 2026-12-03: `ProjectSync`, `SyncManager`, `ServerEvents` and the chunked uploader are gone, and so are the server's workspace, state, audio, video, upload and event endpoints. IndexedDB v8 drops the `pendingSync` store (it only repeated the saved project), the projects and files kept deleted for the server, and the sync fields. Data already on the server's disk (`ROOT_PATH`) is left as it was.

## Consequences

- The app works fully offline and needs no backend: only static hosting for the app and the models.
- A project exists only in the browser that created it. Persistent storage keeps the browser from clearing it, but a lost or reset browser profile loses it.
- Stems run at browser speed for everyone. The spike says WebGPU can beat native CPU once the LSTM is fixed; CUDA speed is gone.
- First use of stems downloads 175–300 MB.
- MP3 export is gone. WAV and MP4 remain.
- No ML runtime dependency: the SCNet engine is our own code (JavaScript and WGSL), with its own maintenance cost. steammeros (native), ffmpeg and the Go toolchain are no longer needed by the app.
- Without WebGPU (most of Linux today) stems need the opt-in local helper (ADR 013); without it the command is disabled.
- OPFS files are invisible in the browser's IndexedDB tools. The space indicator counts them, because `estimate()` covers the whole origin.

## Alternatives considered

- **Keep the server as an optional accelerator for every heavy feature:** fast CUDA stems, but two implementations of everything to keep identical. ADR 013 keeps only stems (checked identical by the SDR gate) and the agent bridge.
- **Everything in IndexedDB:** simplest, but no streamed writes. Every stem, render and model would pass through memory whole.
- **SQLite (WASM) on OPFS:** one store for records and files, but a large dependency for what IndexedDB plus files already cover.
- **Stems on the CPU (WASM):** works without WebGPU, but the model's memory exceeds 32-bit WebAssembly with 20 s chunks, and it is slower. Postponed, not rejected.
- **htdemucs** (as openDAW, demucs-web): runs well on WebGPU with onnxruntime-web, but is worse on every stem on our excerpts (−2.8 dB on bass).
- **onnxruntime-web only:** no engine to maintain, but its LSTM kernel and memory use are outside our control.
