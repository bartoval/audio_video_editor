# ADR 016 — One mixer in WASM, conformed media, streaming

## Status

Accepted (2026-12-04). Replaces the native graph behind ADR 015's interface; completes ADR 010's step 2 (OPFS); keeps ADR 014's EQ formulas.

## Context

ADR 015 measured the native engine: every node costs about 3 µs per 128-frame block, mostly its own overhead (a clip with EQ, 8 nodes, about 29 µs); the audio thread falls behind near 80 clips with EQ; memory grows 92 MB per 4-minute stereo stem; native summing is not bit-deterministic; Chrome cuts a filter's tail when its source ends; resampling depends on the browser (−67 to −90 dB).

A spike (branch `spike/wasm-mixer`, `studio/dsp/RESULTS.md`) built one mixer in C++ → WASM and measured it on the same machine and Chrome:

| Profile | EQ  | Clips | Native µs per clip per block | WASM µs per clip per block | WASM offline, one thread | WASM on the audio thread |
| ------- | --- | ----- | ---------------------------- | -------------------------- | ------------------------ | ------------------------ |
| worst   | yes | 20    | 29.0                         | 1.79                       | 74.5×                    | 0 late s, 1.9% busy      |
| worst   | no  | 20    | 11.7                         | 0.34                       | 395×                     | 0 late s, 0.6%           |
| worst   | yes | 80    | 30.3 (1 late s in 60)        | 1.83                       | 18.3×                    | 0 late s, 7.2%           |
| worst   | no  | 80    | 11.9                         | 0.37                       | 90.5×                    | 0 late s, 1.5%           |
| worst   | yes | 320   | not run (29.5 GB)            | 1.73                       | 4.8×                     | 0 late s, 22–24%         |
| spread  | yes | 40    | 264 µs per block             | 10.6 µs per block          | 251×                     | 0 late s, 0.9%           |

Busy: share of the block's 2.67 ms, mean of 60 s. Every realtime run (headless and headed on the real output, audio in memory or written by a producer worker) had 0 late seconds and 0 underruns. Output bit-identical in Node, Chromium 156, Firefox 159 and a native g++ build; within 1e-6 of the JS reference mixer; EQ within 1.1e-5 dB of `eq.js`. Module: 13.8 KB, no imports but its memory.

## Decision

### 1. Structure

- **One AudioWorklet mixer**, C++ built to WASM, holds the whole plan and mixes every clip: ring or memory source → fades → gain → gate → EQ ⇄ compressor → de-esser (ADR 024) → pan → sum in a fixed order → buses → master → transport declick → output. A reader worker fills ring buffers in the module's shared memory (section 3). The main thread is out of the audio path: it sends plan changes and transport commands, and reads status.
- **One instance runs code on that memory, the worklet's** (each instance has its own stack at the same address). The main thread and the reader only write bytes from JS, through single-producer single-consumer structures: one command queue from the main thread, the rings from the reader.
- **Native stays** for the context, the output and the library player's media element.
- **ADR 015's interface does not change** for callers: `setMix`, transport, `setPreview`, `listen`, `audition`, `tap`, `status`, `source`, `renderOffline`, `decode`.
- **The module exports an ABI version**, checked when the engine starts. On a mismatch (a stale cached `.wasm` next to new JS, through the service worker) the engine refuses to start and the app reloads its files.
- **Cross-origin isolation (COOP/COEP) becomes a hard requirement:** the mixer has no engine without `SharedArrayBuffer`. A page that is not isolated says so plainly (an error that stays on screen) and does not play.

### 2. Media

- **A conformed copy of every audio** in OPFS: PCM float32, interleaved, at the project rate (48 kHz, fixed), made once at import in a worker, in pieces (never the whole file in memory): decode at the file's own rate, resample, write; the peaks are computed in the same pass.
  - Decoding: WebCodecs through mediabunny (already a dependency) for every container and codec it reads; PCM WAV is read by mediabunny itself. AIFF and AIFF-C are read by a small reader of ours (mediabunny has none): big-endian PCM of 8 to 32 bits, `sowt` and `fl32`; other encodings are refused with a message.
  - The encoder's delay and padding are dropped as the container declares them: an MP3's LAME tag, an MP4's edit list (one edit), an Ogg Opus stream's granules and pre-skip. Never a guessed trim.
  - Fallback: `decodeAudioData` on the main thread, in an `OfflineAudioContext` at the file's own rate (no resampling by the browser), for a codec the browser's WebCodecs lacks, for any file whose trims are missing or not understood (an MP3 without a LAME tag, an MP4 without an edit list, an Opus stream not starting at granule 0, anything unknown), and for Vorbis and raw AAC, whose trims differ by browser: each browser keeps the alignment its saved projects have (projects never leave the browser that made them, ADR 010). That is the one case where a whole file is in memory; it is noted on the import.
- **The original file is kept** as imported, in OPFS too. Stems and stretch/pitch renders are written conformed directly.
- **Data safety:** the file is written first, then its record. Files without a record are cleaned at start.
- **No compatibility with old data before the first release.** There are no users and no saved projects to keep: development data is wiped when a format changes. The mixer engine reads only conformed files; audio kept as blobs in IndexedDB is neither read nor migrated. `migrateProject` stays, for the project's own format.
- **Reads never take an exclusive lock:** the reader, the export, the audition and a second tab read the same files (how, per browser: section 3). Exclusive access is only for the import's writing.
- **Resampler: r8brain-free-src**, in a second module used only at import.
  - Its license suits AGPL-3.0, checked: MIT, plus the notice of Takuya Ooura's FFT (`fft4g`, its default FFT), which allows any use without fee. Both notices are kept.
  - It is adopted only if it passes C4 at −120 dB (THD+N and images, up to 20 kHz, with the `Resampling` test). Otherwise we write our own polyphase windowed sinc.
  - That module is built with wasi-libc, not freestanding (r8brain needs the C++ library and libm). WASM's arithmetic is the same in every browser, so its output is the same bytes everywhere; it is not necessarily equal to a native build, whose libm differs.
- **Later options.** Not now: streaming comes first, with raw float32; then disk use is measured.
  - A WAV already at the project rate read in place, without a copy; a selectable project rate.
  - The conformed copy as a cache that can be evicted where the original exists, and made again from it when needed.
  - FLAC 24-bit for the conformed copy: 47–64% smaller than float32 on WAV sources; an MP3 at 320 kbps still takes 5 to 6 times its own size (float32: 9.6 times). Integer decoding gives the same bytes in every browser, and FLAC's seek table lets the reader start at any frame; the decoder's cost is measured with the benchmark.
  - Stems written at 48 kHz directly, so they have no second copy: already decided above (stems are written conformed).

### 3. Rings

- **A ring is a window on a source file, addressed by source frame**, not a stream in play order. Moving a playing clip in time invalidates nothing.
- **The mixer is the only brain.** It alone knows clips, loops and the timeline, and asks for what it will play. The reader knows files by source index (told by `postMessage` when a file is first used, off the audio path) and fills what the rings' headers ask for.
- **A ring's header** (64 bytes in shared memory) is the whole agreement:
  - the request: source, first frame, end (exclusive), written by the mixer under a sequence that is odd while it changes; its even value is the request's generation, and only grows;
  - `consumed`: how far the mixer has read a sliding window;
  - `written`: the frames written from the first one and the generation they were written for, in one atomic 64-bit store. A voice reads a frame only if that generation is its request's and the frame is written; a read that ends after its request changed is dropped by the reader.
- **Two kinds of window.**
  - _Fixed_, when the window fits the ring: filled once, read any number of times, and shared by every voice that asks for the same one (a clip and its audition, a short loop).
  - _Sliding_, when it is longer: the reader never writes past `consumed` plus the ring's frames. The mixer keeps 0.25 s behind the playhead, so a pause and resume or a small step back reuse the ring.
- **The window a voice asks for:** its clip's whole region when it fits a ring; else the part a loop plays, when that fits; else a sliding one from the frame it needs to the region's end.
- **A jump inside the source** (a loop's wrap, a seek, a moved clip) takes a fresh ring: a voice holds its current ring and its next one. The old one is released at the jump, and its request's new generation makes late writes harmless.
- **Rings are assigned ahead.** At the end of each block the mixer plans what plays within a horizon of 1 s: clips about to start, the pass after an armed loop's wrap. While stopped, rings are primed where the playhead stands, so a play starts within a block.
- **A ring holds 2^18 samples (1 MiB), interleaved at its source's channels;** its frames are the largest power of two that fits:

  | Channels | Frames | Seconds |
  | -------- | ------ | ------- |
  | 1        | 262144 | 5.46    |
  | 2        | 131072 | 2.73    |
  | 3, 4     | 65536  | 1.37    |
  | 5 to 8   | 32768  | 0.68    |

  In a ring too small for them, the priming and what is kept behind take a half and a quarter of it.

- **The pool** starts at 32 rings and grows by 16 or more when `status` says voices wanted one: in place when the memory has room, else the mixer is rebuilt with more while stopped. Until then those voices are silent, and fade in.
- **The reader** is a worker. It takes one read per ring at a time, the rings with the least ahead first.
  - It wakes at once on a request (the mixer notifies a word the reader waits on with `Atomics.waitAsync`) and every 10 ms, to refill the sliding rings.
  - It reads without an exclusive lock, by the way measured fastest that does not wait for the page: read-only sync access handles in Chromium; `getFile()` and a slice read with `FileReaderSync` in Firefox, whose `slice().arrayBuffer()` is served only when the page's thread is free (0 of 30 requests while the page was busy). Elsewhere the same order: sync access handles where two read-only ones open on one file, else `FileReaderSync`, and `slice().arrayBuffer()` only last.
  - A new request has its first frames in about 1 ms (median 0.6 to 1.0 ms, worst 1.7 ms, the page idle or busy).
- **Parameters**, measured with a hook that stalls the reader (`docs/bench/audio-engine.md`):

  | Parameter                        | Value                                             |
  | -------------------------------- | ------------------------------------------------- |
  | Ring                             | 2^18 samples, 1 MiB                               |
  | Primed before a play starts      | 0.5 s per voice, or its whole window when shorter |
  | Low-water mark of a sliding ring | 1.5 s, at most half the ring                      |
  | Kept behind the playhead         | 0.25 s                                            |
  | Horizon                          | 1 s                                               |
  | Read at a time                   | 16384 frames                                      |
  | Reader's wake                    | 10 ms, and at once on a request                   |

### 4. Control

- **Changes are binary commands**, stamped with the frame to apply them at, through a lock-free queue in shared memory: fixed 64-byte records (type, voice or bus index, a 64-bit frame, a payload).
  - The queue holds 4096 records (256 KiB): a change of every clip of a 320-clip mix fits in one pass.
  - There is no `postMessage` on the audio path after setup.
- **Commands apply in atomic groups**, ended by a commit record: an 8-band EQ is never half applied.
- **A full queue never drops.** The main thread keeps the groups that did not fit, in order, and retries on the next frame.
- **A whole plan is loaded through a staging area**, swapped in at once at a block's start.
- **Changes while playing are ramped inside the mixer:** 5 ms linear for gain and pan, a 10 ms crossfade between the old and the new filter for the EQ. Events are sample-accurate (blocks are split).
- **Previews:** they stay composed in `Engine.js` (mix + overrides); the mixer gets resolved parameters. Listen is a voice flag. Audition is a second transport in the mixer, outside the timeline's.
- **Transport:**
  - The mixer starts a play itself, at the first block where the rings of the voices sounding at its start are primed.
  - A start has a time limit of 2 s: a source that never becomes ready does not hold the transport. Past the limit the play starts with that voice silent, and `status` reports it. A clip whose audio is known not to come (missing on this device, unreadable) is not waited for at all.
  - **Loops** are the mixer's: a loop record, sent through `setLoop(range)`, an addition to ADR 015's interface. The wrap is on the sample, inside a block: the mix fades out over the loop's last 4 ms and in over its first 4 ms. A true crossfade of the two ends is a later option.
  - **The time heard.** Each block of the master publishes the context frame it starts at, the timeline frame it plays, where it wraps and which play it belongs to. `heardTime()` maps the frame at the speakers through those blocks, so it is exact across a wrap and a seek. Frames are 64-bit (the spike's int32 overflows after 12.4 h). `status` is read under a sequence, never half written.
- **A starved ring never waits and never clicks:** time goes on; the voice fades out over the 4 ms before its last written frame and back in when data returns; `status` counts the starved frames. The same covers a slow disk, a clip added under the playhead, a source still being rendered and a pool without a free ring.
- **A sounding clip that moves or changes its source** fades out over 4 ms, changes, and fades in at its new place.
- **Taps:** a tapped voice's post-EQ signal and the master go to small rings read by the main thread. The spectrum is a small FFT on the main thread over the tap ring: drawing is not bit-critical. The tests capture from the same rings. The loudness meters (ADR 024) are module code: the master's always, the tapped voice's from the same signal, their readings published under a sequence.

### 5. DSP rules

- **Fades by formula, per sample.** This replaces the sampled curves (100 points per second joined by straight lines), up to 7.4e-4 different during a fade. The JS reference mixer moves to the formulas, and the module's goldens are recorded from it (stages below).
- **The module's own math:** IEEE operations only; biquads and sums in double precision; clips summed in clip-id order; no fast-math, no contraction (`-ffp-contract=off`).
- **Tails:** in playback they ring until −200 dBFS, then their state is set to exactly zero. States below 1e-30 are zeroed each block, so there are no denormals, which WASM cannot flush.
- **The export is exactly the requested range** (the project's length by default), never longer: a tail still ringing at its end is faded out by the 4 ms edge rule. An MP4's audio must not outlast its video.
- **Frames are 64-bit integers.**
- **Memory is sized to the plan, not to a 4 GB maximum** (large shared reservations can fail on some devices):
  - a voice's state is about 2.5 KB, 5 KB with its crossfade filter: 1024 voices take 5 MB;
  - a ring is 1 MiB in stereo, 0.5 MiB in mono;
  - taps take 2 × 128 KiB, the command queue 256 KiB, the staging area the size of one plan.
- **What that gives:** spread 40 (8 at once) about 16 MiB; worst 80 about 90 MiB; worst 320 about 340 MiB. The maximum is declared as the need plus 50%.
- **Outgrowing it.** A shared memory cannot grow past its declared maximum, so the mixer is rebuilt with more memory while stopped. If a plan outgrows it while playing, the extra voices stay silent and `status` reports them.

### 6. Build

- **Compiler:** clang from a pinned wasi-sdk (version and SHA-256 in the build script), freestanding for the mixer: no libc, no WASI.
- **The built `.wasm` is committed.** CI rebuilds it and compares the bytes; `npm run build:dsp` builds it locally.
- **Tests:** native tests under ASan and UBSan (the owner installs libasan and libubsan): the fixture, byte for byte against the `.wasm`, and the ring protocol's random sequences with a simulated reader (`dsp/tests/native/rings.cpp`; the ring path takes 32-bit addresses, so its pool is mapped below 2 GiB). Node tests of the `.wasm` in `npm test`.

### 7. Export

The same module, in a Worker with its own memory (`export.worker.js`): no `OfflineAudioContext`, no decoded audio. It runs on one thread: there is no parallel export.

- **It reads the files through the same rings as playback,** filled by a reader in the same worker before the blocks that need them. Stopped at the range's start, the mixer asks for the rings of what plays there; once they are filled (the pool grown when it wanted more), the play starts with its first block. Then the rings are topped up every 8 blocks, far less than what a ring keeps ahead. Rather than windows of memory per clip: one reading scheme, the one stage 3 tests, so the export is what playback gives, bit for bit, and its memory follows the clips playing at once, not the length.
- **Offline nothing starves:** a block runs only once its frames are there. Should one starve all the same, the export fails rather than write a fade-out.
- **The mix is handed on in pieces** of a second, each when the writer asks for the next: the WAV writer and the MP4 muxer (mediabunny) take them as they come, so the whole mix is never in memory. `renderOffline` gathers the same pieces into one buffer (tests, short renders).
- **Exactly the range:** a tail still ringing at its end fades out over 4 ms (section 5). An MP4's sound is the picture's length, to the frame: the range ends where the video's last frame does, not where the timeline does.
- **Stopping it** (the preview closed while it runs) ends the worker; a stopped or failed export leaves no file.
- Speed and memory: `docs/bench/audio-engine.md`.

## Not decided yet

The plan's binary form leaves room for each, without changing its records:

- **Buses and sends:** a voice's output is a bus index; a send is its own record (source, bus, gain, pre or post).
- **Automation:** a parameter command already carries a frame and a ramp; automation is a stream of such commands, or a points block in the plan.
- **Latency compensation:** an insert record has a latency field; the mixer delays the parallel paths.
- **A limiter** on the Master bus (ADR 018): gate, compressor and de-esser are built (ADR 024).

## Stages

Each stage is usable on its own; the native engine stayed until the last.

- **2a. The mixer in the app, behind a developer switch**, its sources still in memory: transport, previews, listen, audition, taps, status.
  - Decoded audio is copied into the module's memory, so it takes twice today's RAM: for developers only.
  - Checks: the reference mixer (on the formulas) within 1e-6; a realtime capture bit-identical to the module's offline render; the same bytes in Chromium and Firefox.
- **2b. Conformed media, OPFS storage and the resampler**, independent of 2a. The license check is done; the C4 check is part of this stage.
- **3. Reader worker and rings: streaming.** Done: the mixer engine reads every source through rings; memory and starved frames are in `docs/bench/audio-engine.md`.
- **4a. Export through the module, and the mixer as the default engine.** Done (section 7).
- **4b. The native graph removed.** Done: the native engine (`Engine.js`), its graph wiring and nodes, its offline render and capture worklet, the decoded-audio cache (`BufferCache`), the EQ's chain of `BiquadFilterNode`s (its formulas stay in `eq.js`, for the curve), the switch `studio.engine` and `VITE_ENGINE`; the native goldens and the native-vs-module check. The mixer is the only engine. Native Web Audio stays for the context and its output, the library player's media element, and the import's `decodeAudioData` fallback. The pan of projects saved before version 3 is checked in plain math: Web Audio's equal-power `PannerNode` at (x, 0, 1−|x|) and its migrated pan by the `StereoPannerNode` law give the same gains.

Before the first release (the project is local, with no users yet): a listening pass, and WebKit measured (macOS or a container: Playwright's WebKit does not run on this Fedora machine).

## Consequences

- **CPU:** at 80 clips with EQ, the audio thread goes from just over its budget to about 7% of it. Memory follows polyphony, not project length.
- **Bit-identical output in every browser:** the goldens become the module's, and a browser update no longer changes them.
- **A second language in the repository**, C++, with its own build and toolchain. The committed `.wasm` keeps the app buildable without it.
- **Fades sound slightly different** from today's sampled curves (at most 7.4e-4); edge fades and all saved projects get the formula curves.
- **Storage:** OPFS holds two copies of each import, the original and the conformed one (float32, about 23 MB per stereo minute).
- **The page must be cross-origin isolated** to play at all, in development, in preview and wherever it is hosted.

## Alternatives considered

- **Keep the native graph** and trim nodes further: ADR 015's fixes are done, and each remaining node still costs about 3 µs. It neither sums deterministically nor keeps a filter's tail.
- **A worklet in JavaScript:** no compiled toolchain, but no SIMD for the biquads and the browser's `Math` in the coefficients. It gives up the bit-identical output.
- **Rust instead of C++:** decided against on 2026-12-03. C++ reuses the C and C++ audio libraries (Rubber Band already, r8brain) and has native tests under ASan and UBSan; the spike shows clang alone is enough.
- **Emscripten:** a runtime and WASI-like imports the mixer does not need; wasi-sdk's clang in freestanding mode produces a 14 KB module with one import.
- **Parallel export:** not needed at 18× real time, and a second memory per worker.
