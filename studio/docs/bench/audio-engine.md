# Audio engine benchmark

How far today's engine (ADR 015: native Web Audio nodes, every source decoded in memory) goes before memory or the audio thread give out. Run it with `npm run bench:audio` (the dev server on :8081); options in `tools/bench/run-audio-bench.mjs`.

## Setup

- **Project:** N sources × 4 stems, each a clip over a whole 240 s stereo source at 48 kHz, every clip with a 4-band EQ. The sources are synthetic; each is decoded on its own, as distinct library files are.
- **Machine:** AMD Ryzen 7 7840HS (16 threads), 32 GB RAM, Fedora, Linux 7.3.6.
- **Browser:** Google Chrome 160.0.8187.0 canary, headless, audio muted. One run per N, each in a fresh browser.

What each column measures:

| Column | How |
|---|---|
| Decoded audio | the engine's decoded buffers (`BufferCache`) |
| Memory taken | how much the system's available memory dropped during the load. `measureUserAgentSpecificMemory` sees only JavaScript and the DOM (3 MB here), not audio buffers |
| Load | from the mix sent to every clip ready (read and decoded) |
| Play to sound | from `play()` to the first non-silent frame at the output, through a probe worklet and `getOutputTimestamp()` |
| Late seconds, audio behind | over 60 s of playback, a probe worklet compares each second of audio with the wall clock (`currentFrame` against `Date.now()`). A second of audio that takes over 1.05 s is late. This Chrome has neither `renderCapacity` nor `playoutStats` |
| Export | `renderOffline` of the whole 240 s. Its time over 240 s is how much of real time the graph needs on one thread |

## Results (2026-12-03)

| N | Clips | Decoded audio | Memory taken | Load | Play to sound | Late seconds | Audio behind after 60 s | Export (× real time) |
|---|---|---|---|---|---|---|---|---|
| 5 | 20 | 1.84 GB | 1.74 GB | 2.5 s | 176 ms | 0 of 60 | 48 ms | 67.5 s (0.28) |
| 10 | 40 | 3.69 GB | 3.78 GB | 4.1 s | 173 ms | 0 of 60 | 48 ms | 132.0 s (0.55) |
| 20 | 80 | 7.37 GB | 7.65 GB | 9.7 s | 147 ms | 48 of 48 | 11.2 s | 290.2 s (1.21) |
| 40 | 160 | not run: needs 14.7 GB | | | | | | |
| 80 | 320 | not run: needs 29.5 GB | | | | | | |

## Reading

- **Memory grows with project length**: 92 MB per stereo stem of 4 minutes, all of it held while the project is open. On this 32 GB machine 80 clips still fit. On an 8 GB laptop 20 clips (1.8 GB), or a few 10-minute stems, already take a large share; 40 and 80 sources could not be run here.
- **The audio thread gives out between 40 and 80 clips**, each with a 4-band EQ: about 1.4% of real time per clip (export 0.28 at 20 clips, 1.21 at 80). At 80 clips the playback falls behind every second, 11 s in a minute. Each clip runs 4 biquads, 2 gains, a panner and an `AnalyserNode` for the Inspector's spectrum, even when nothing reads it.
- **Starting playback is quick**: 150–180 ms to the first sound at every size, 80 ms of them the scheduling lookahead. Loading grows with decoding (about 0.12 s per clip).
- **The export is slow for long projects**: it renders on one thread at the cost above, 67 s for 4 minutes of 20 clips.

## Next step

**Streaming first.** Memory is the limit that does not depend on the machine's speed and grows with every minute of audio, and the engine's interface already leaves room for it (ADR 015, section 7). The audio thread's limit comes later and has cheaper fixes to try first: an analyser only while a spectrum is read, no filter for a flat band. DSP in WASM would not make the biquads cheaper (they are native already); it is for what Web Audio lacks (dynamics, meters).
