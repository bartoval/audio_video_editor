# Audio engine benchmark

How far the engine (ADR 015: native Web Audio nodes, every source decoded in memory) goes before memory or the audio thread give out. Run it with `npm run bench:audio` (the dev server on :8081); options in `tools/bench/run-audio-bench.mjs`.

## Setup

- **Profiles.** _worst_: N sources × 4 stems, every clip from start to end of a 240 s project. _spread_: a realistic arrangement, 40 sources of 30 s one after the other, each starting 3.75 s after the previous, so at most 8 play at once (176 s); its playback is measured from 30 s, once 8 overlap.
- **EQ.** Each profile with an EQ on every clip and without any. The EQ has four bands with real gain, so no band is flat: low shelf −2 dB at 80 Hz, peak −3 dB at 120 Hz (Q 1.4), peak +2 dB at 3 kHz, high shelf +1.5 dB at 10 kHz. Without it a clip still has its source, two gains for fades and volume, the EQ's input and output gains and analyser, and its panner.
- **Sources** are synthetic stereo 48 kHz, each decoded on its own, as distinct library files are.
- **Machine:** AMD Ryzen 7 7840HS (16 threads), 32 GB RAM, Fedora, Linux 7.3.6. **Browser:** Google Chrome 160.0.8187.0 canary, headless, audio muted. One run per row, each in a fresh browser, kept awake (`systemd-inhibit`).

| Column                     | How                                                                                                                                                                                                                                  |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Decoded audio              | the engine's decoded buffers (`BufferCache`)                                                                                                                                                                                         |
| Browser memory             | proportional set size of every process of the browser, after loading                                                                                                                                                                 |
| Load                       | from the mix sent to every clip ready (read and decoded)                                                                                                                                                                             |
| Play to sound              | from `play()` to the first non-silent frame at the output (a probe worklet and `getOutputTimestamp()`); 80 ms of it are the scheduling lookahead                                                                                     |
| Late seconds, audio behind | over 60 s of playback, a probe worklet compares each second of audio with the wall clock (`currentFrame` against `Date.now()`): a second that takes over 1.05 s is late. This Chrome has neither `renderCapacity` nor `playoutStats` |
| Export                     | `renderOffline` of the whole project; × real time is the project's length over that time                                                                                                                                             |

## Before the fixes (2026-12-04)

| Profile | EQ  | Clips | Length | Decoded audio | Browser memory | Load  | Play to sound | Late seconds | Audio behind | Export (× real time) |
| ------- | --- | ----- | ------ | ------------- | -------------- | ----- | ------------- | ------------ | ------------ | -------------------- |
| worst   | yes | 20    | 240 s  | 1.84 GB       | 2.44 GB        | 2.3 s | 170 ms        | 0 of 60      | 46 ms        | 65.7 s (3.7×)        |
| worst   | no  | 20    | 240 s  | 1.84 GB       | 2.44 GB        | 2.4 s | 172 ms        | 0 of 60      | 49 ms        | 36.7 s (6.5×)        |
| worst   | yes | 40    | 240 s  | 3.69 GB       | 4.28 GB        | 3.9 s | 123 ms        | 0 of 60      | −11 ms       | 134.2 s (1.8×)       |
| worst   | no  | 40    | 240 s  | 3.69 GB       | 4.28 GB        | 3.9 s | 181 ms        | 0 of 60      | 48 ms        | 76.9 s (3.1×)        |
| worst   | yes | 80    | 240 s  | 7.37 GB       | 7.97 GB        | 6.9 s | 167 ms        | 52 of 52     | 7.7 s        | 270.7 s (0.9×)       |
| worst   | no  | 80    | 240 s  | 7.37 GB       | 7.97 GB        | 7.5 s | 171 ms        | 0 of 60      | 48 ms        | 152.2 s (1.6×)       |
| spread  | yes | 40    | 176 s  | 0.46 GB       | 0.88 GB        | 0.6 s | 171 ms        | 0 of 60      | 52 ms        | 22.1 s (8.0×)        |
| spread  | no  | 40    | 176 s  | 0.46 GB       | 0.88 GB        | 0.6 s | 168 ms        | 0 of 60      | 45 ms        | 13.3 s (13.3×)       |

160 and 320 clips were not run: they need 14.7 and 29.5 GB decoded.

## After each fix (2026-12-04)

The same runs, without the worst case of 40 clips; each on a frozen copy of its commit. Memory, load and play to sound did not change (within 10 ms); muting (B3) and the overload report (B5) change nothing here, the benchmark has no muted clips.

| Profile | EQ  | Clips | Before: export · late seconds | B1 analyser only while read   | B2 no EQ chain for flat or absent EQ |
| ------- | --- | ----- | ----------------------------- | ----------------------------- | ------------------------------------ |
| worst   | yes | 20    | 3.7× · 0                      | 4.0× · 0                      | 4.6× · 0                             |
| worst   | no  | 20    | 6.5× · 0                      | 7.2× · 0                      | 11.4× · 0                            |
| worst   | yes | 80    | 0.9× · 52 of 52, 7.7 s behind | 1.0× · 19 of 57, 2.2 s behind | 1.1× · 1 of 60, 18 ms behind         |
| worst   | no  | 80    | 1.6× · 0                      | 1.8× · 0                      | 2.8× · 0                             |
| spread  | yes | 40    | 8.0× · 0                      | 8.5× · 0                      | 10.1× · 0                            |
| spread  | no  | 40    | 13.3× · 0                     | 14.4× · 0                     | 19.0× · 0                            |

After B2 a clip without EQ has 4 nodes (source, the fades' gain, its gain, its pan) and costs 0.0044 of real time; with the EQ, 8 nodes and 0.0108. Still about 0.0011–0.0013 per node: the fixes took nodes away, each node costs what it did.

## Reading

- **Memory grows with project length:** 92 MB per 4-minute stereo stem, all of it held while the project is open, plus about 0.5 GB of browser. 20 clips of 4 minutes take 2.4 GB; the spread project, 40 clips of 30 s, 0.9 GB.
- **Per clip the cost is mostly fixed per node.** Export time per clip, as a share of real time: 0.0078 without EQ (7 nodes), 0.0140 with it (11 nodes), the same at 20, 40 and 80 clips; after the fixes 0.0044 (4 nodes) and 0.0108 (8 nodes). A biquad costs about what a gain costs (0.0011–0.0015 a node, about 3 µs per 128-frame block): what a clip costs is mostly the number of its nodes, not the filtering. A single mixing worklet would remove that per-node cost; a native biquad by itself would not get cheaper in WASM.
- **The audio thread gives out near 1× real time.** At 80 clips with EQ (export 0.9×, so 1.1 of real time needed) playback falls behind every second; at 80 without EQ (0.63 of real time) it keeps up.
- **Clips that are not playing cost little.** The spread project's 40 clips, at most 8 at once, cost 0.125 of real time with EQ, about what 8 clips playing all along cost (0.11): Chrome already skips most of the work of silent nodes.
- **Starting playback** takes about 170 ms everywhere, 80 ms of it the lookahead.
- **The export** renders on one thread: 3.7× real time for 20 clips with EQ (4.6× after the fixes), below the ≥ 10× target; the spread project reaches 10.1× after them. `OfflineAudioContext` exists only on the main thread, so it cannot be split across cores.

## Through the WASM mixer (ADR 016, stage 2a, 2026-12-04)

`npm run bench:audio -- --engine mixer`: the same profiles through the app's engine with the developer switch on, and through the native engine again in the same session. Same machine and browser.

| Profile | EQ  | Clips | Engine | Browser memory | Load  | Play to sound | Late seconds | Audio behind | Export (× real time) |
| ------- | --- | ----- | ------ | -------------- | ----- | ------------- | ------------ | ------------ | -------------------- |
| worst   | yes | 20    | native | 2.46 GB        | 2.9 s | 116 ms        | 0 of 59      | 7 ms         | 50.3 s (4.8×)        |
| worst   | yes | 20    | mixer  | 4.97 GB        | 4.1 s | 44 ms         | 0 of 59      | −2 ms        | 7.3 s (33.0×)        |
| worst   | no  | 20    | native | 2.46 GB        | 2.3 s | 117 ms        | 0 of 59      | −3 ms        | 22.1 s (10.9×)       |
| worst   | no  | 20    | mixer  | 4.97 GB        | 3.9 s | 34 ms         | 0 of 59      | −2 ms        | 5.0 s (48.2×)        |
| spread  | yes | 40    | native | 0.91 GB        | 0.6 s | 122 ms        | 0 of 59      | 0 ms         | 18.2 s (9.7×)        |
| spread  | yes | 40    | mixer  | 2.10 GB        | 2.2 s | 24 ms         | 0 of 59      | 8 ms         | 1.9 s (92.4×)        |
| spread  | no  | 40    | native | 0.91 GB        | 0.5 s | 126 ms        | 0 of 59      | −3 ms        | 9.4 s (18.8×)        |
| spread  | no  | 40    | mixer  | 2.10 GB        | 2.1 s | 29 ms         | 0 of 59      | 8 ms         | 1.3 s (137.3×)       |

Not run with the mixer: worst 40 (it would hold 11 GB: the decoded audio, the mixer's copy and the export's copy) and worst 80 and over (past the 4 GiB a wasm32 module addresses).

- **Export** 7 to 10 times faster: 33× real time for 20 clips with EQ, 92× for the spread project.
- **Play to sound** 24–44 ms: the mixer starts at its next block, with no scheduling lookahead.
- **Memory** is higher in this stage, as the ADR expects: every source is copied into the mixer's memory, and the export copies it again. Loading takes longer for the same reason. Streaming (stage 3) removes both copies.

## Streaming through the rings (ADR 016, stage 3, 2026-12-04)

`TMPDIR=~/.cache npm run bench:audio -- --engine mixer --profiles worst,spread,hour --eq on`. The mixer holds no decoded audio: a reader worker reads the conformed files from OPFS into its rings as it plays. The page writes those files first (at most 20 distinct ones, shared by the clips beyond); before the play they are dropped from the system's page cache, so they are read from the disk (NVMe, btrfs). Export is not run: it goes through the module in stage 4. Same machine and browser.

| Profile | Clips | Length | Browser memory, loaded | While playing (min to max, every 10 s) | Rings in use | Mixer memory | Starved frames | Play to sound | Late seconds | Audio behind |
| ------- | ----- | ------ | ---------------------- | -------------------------------------- | ------------ | ------------ | -------------- | ------------- | ------------ | ------------ |
| worst   | 20    | 240 s  | 0.48 GB                | 0.47 to 0.48 GB                        | 20 of 32     | 39 MiB       | 0              | 44 ms         | 0 of 59      | 8 ms         |
| worst   | 80    | 240 s  | 0.50 GB                | 0.54 to 0.56 GB                        | 80 of 80     | 87 MiB       | 0              | 48 ms         | 0 of 59      | 7 ms         |
| worst   | 320   | 240 s  | 0.50 GB                | 0.82 to 0.88 GB                        | 320 of 320   | 327 MiB      | 0              | 48 ms         | 0 of 59      | 6 ms         |
| spread  | 40    | 176 s  | 0.48 GB                | 0.45 to 0.49 GB                        | 8 of 32      | 39 MiB       | 0              | 45 ms         | 0 of 59      | −3 ms        |
| hour    | 1     | 3600 s | 0.44 GB                | 0.44 to 0.47 GB over 5 minutes         | 1 of 32      | 39 MiB       | 0              | 48 ms         | 0 of 299     | −1 ms        |

All with the EQ. The hour is one stereo source played from its tenth minute for 300 s: decoded whole it would be 1.38 GB.

- **Memory follows polyphony, not length:** about 1 MiB of ring per voice sounding, 20 voices or 320; the spread project, 40 clips with at most 8 at once, uses 8 rings. Worst 20 took 2.46 GB with the native engine and 4.97 GB with the mixer of stage 2a; it now takes 0.48 GB. Worst 320 (29.5 GB decoded) now runs in 0.88 GB.
- **Flat while playing:** the hour-long source stays within 0.44–0.47 GB over five minutes.
- **No starved frame, no late second** in any run, read from disk.
- **Opening** waits for nothing: a clip is ready once its file is found (`describe`). Opening 20 clips of 4-minute MP3s (`docs/bench/import.md`): the native engine 3.42 s (it reads the conformed copies whole), the mixer 0.01 s; from play to the first frame heard 38 ms and 132 ms (the mixer starts once each voice has 0.5 s in its ring, read from the files on the first play).

### The rings' parameters

Measured with the test hook that stalls the reader (`tests/integration/Rings.integration.test.js`, Chromium and Firefox the same):

| Reader stalled while one stereo clip plays | Starved frames                                                                                                                 |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------ |
| 200 ms, 500 ms, 1 s, 1.5 s                 | 0                                                                                                                              |
| 2 s                                        | 15454 (0.32 s)                                                                                                                 |
| 2.5 s                                      | 39518 (0.82 s)                                                                                                                 |
| 3 s                                        | 33886 in Chromium, 33374 in Firefox; it fades out and back in, no step steeper than the signal's own (1.0×, 1.014× in Firefox) |

A stereo ring holds 2.73 s; with 0.25 s kept behind the playhead and the reader refilling below 1.37 s ahead (half the ring), a stall of up to about 1.7 s is absorbed. A new request has its first frames in about 1 ms (median 0.6–1.0 ms, worst 1.7 ms, page idle or busy), so 0.5 s of priming and a horizon of 1 s leave a wide margin: no run above starved at normal load. A larger ring would absorb longer stalls at 1 MiB per voice more.

## Export through the mixer (ADR 016, stage 4a, 2026-12-04)

`TMPDIR=~/.cache npm run bench:audio -- --engine mixer --profiles worst,spread,hour --eq on`. The export is the module in a worker, reading the conformed files through rings (ADR 016, section 7), its pieces taken as the WAV writer takes them; the files dropped from the page cache first, so read from disk. Browser memory sampled every 2 s of the export. Same machine and browser.

| Profile                | Clips | Length | Export | × real time | Browser memory while exporting | Before: stage 2a, from memory |
| ---------------------- | ----- | ------ | ------ | ----------- | ------------------------------ | ----------------------------- |
| worst                  | 20    | 240 s  | 5.7 s  | 41.9×       | 0.52 GB                        | 33.0×, 4.97 GB                |
| worst                  | 80    | 240 s  | 19.9 s | 12.0×       | 0.68–0.76 GB                   | not run (past 4 GiB)          |
| worst                  | 320   | 240 s  | 72.7 s | 3.3×        | 1.25–1.47 GB                   | not run                       |
| spread                 | 40    | 176 s  | 1.4 s  | 122.9×      | under 2 s, not sampled         | 92.4×, 2.10 GB                |
| hour (1 stereo source) | 1     | 3600 s | 6.6 s  | 549.5×      | 0.52–0.53 GB, flat             | not run (1.4 GB decoded)      |

All with the EQ. The playback mixer is still open during the export, with its own rings (39 to 327 MiB).

- **Memory follows the clips at once, not the length:** an hour exports in the memory of a 4-minute project; worst 320 takes a ring per clip (336 MiB in the worker), not the 29.5 GB its audio decodes to.
- **Speed:** 20 clips with EQ at 42× real time; the spike's in-memory module gave 74.5× at 20, 18.3× at 80 and 4.8× at 320 (`studio/dsp/RESULTS.md`). The difference grows with the clips: each reads its own file through its ring (320 clips copy 29 GB from the files over the export), where the spike read memory already in place.
