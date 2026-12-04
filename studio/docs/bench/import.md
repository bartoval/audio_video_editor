# Import benchmark

What stage 2b of ADR 016 costs: importing to OPFS (the original kept, a conformed copy made), and opening a project from the conformed copies instead of decoding. Run it with `node tools/bench/run-import-bench.mjs` (the dev server on :8081); FFmpeg makes the files.

**Machine:** AMD Ryzen 7 7840HS (16 threads), 32 GB RAM, Fedora, Linux 7.3.6. **Browser:** Google Chrome 160 canary, headless. 2026-12-04.

## Import, one minute of stereo at 44.1 kHz

| Format | Decoder | Time per minute of audio | Original | Conformed copy |
|---|---|---|---|---|
| MP3 192 kbps | ours | 0.68 s | 1.4 MB | 23.0 MB |
| M4A (AAC 192 kbps) | ours | 0.50 s | 1.5 MB | 23.0 MB |
| Opus 128 kbps | ours | 0.47 s | 1.3 MB | 23.0 MB |
| FLAC 16-bit | ours | 0.69 s | 4.7 MB | 23.0 MB |
| WAV 16-bit | ours | 0.75 s | 10.6 MB | 23.0 MB |
| WAV 24-bit | ours | 1.05 s | 15.9 MB | 23.0 MB |
| AIFF 16-bit | ours | 0.71 s | 10.6 MB | 23.0 MB |
| Ogg Vorbis | the browser's (fallback) | 0.34 s | 0.9 MB | 23.0 MB |

The time is decoding, resampling, writing both files, checking the original (read back, SHA-256) and the peaks, in the worker.

## Opening a project of 20 clips of 4-minute MP3s

Until every clip is ready in the engine, each in a fresh page.

| Audio kept | Open |
|---|---|
| as before this stage: blobs, decoded by the browser | 2.4 s |
| conformed copies, read (after the move: 39 s for the 20) | 3.4 s |

Opening no longer decodes, but it is not faster yet: it reads 1.84 GB of conformed copies and lays out their channels on the main thread, where the browser decoded 113 MB of MP3 on several threads. Until stage 3, every engine holds whole sources in memory either way; the reader worker and rings of stage 3 read only what plays.
