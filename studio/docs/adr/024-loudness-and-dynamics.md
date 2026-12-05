# ADR 024 — Loudness and dynamics in the mixer

## Status

Proposed (2026-12-04). Both parts are built: the loudness meters, and the dynamics of a clip (gate, compressor, de-esser). Extends ADR 016 §4 (taps, module code) and plays ADR 017's slots; used by ADR 017 (Match loudness, the level meter, the slots' summaries), ADR 018 (Match target) and ADR 022 (the export's report), which wire it.

## Context

Web Audio has no loudness or true-peak meter (ADR 015). Match loudness, Match target and the export's report all need one, the same in every browser, and the same live as offline: what the meter reads after a play must be what a measure of that range gives.

Its `DynamicsCompressorNode` is not specified algorithmically and sounds different per browser, and there is no gate or de-esser (ADR 015). A clip's slots (ADR 017) must sound the same everywhere, in playback and in the export.

## Decision

### Loudness

### 1. What it measures

ITU-R BS.1770-5, EBU Tech 3341 (meter) and Tech 3342 (loudness range), in the module (C++ → WASM, double precision, IEEE operations only: ADR 016 §5), `dsp/src/loudness.cpp`:

- **K-weighting** with the standard's coefficients for 48 kHz, the project's rate (ADR 015): the meter assumes it. Direct form I.
- **Channels:** left and right, weight 1.0 each. The meter measures the stereo the mixer plays: a 5.1 file is measured as it is folded down (ADR 016), not with the standard's surround weights.
- **Momentary** (400 ms) and **short-term** (3 s), and the most each reached; **integrated** (400 ms gating blocks every 100 ms, absolute gate −70 LUFS, relative −10 LU); **loudness range** (short-term values every 100 ms, gates −70 LUFS and −20 LU, 10th to 95th percentile, ranks rounded as Tech 3342's reference does); **sample peak**; **true peak** (4× over-sampling through Annex 2's 48-tap filter, as four phases of 12).
- **Histograms, not lists:** gating blocks and short-term values are counted in bins of 0.01 LU (−70 to +10 LUFS), grouped by 1 LU, so an hour costs what a minute does. A value within 0.005 LU of a relative threshold may fall on either side of it; the integrated loudness averages the blocks' exact energies.
- **True peak where it can rise:** a phase gives at most its inputs' largest magnitude times its gain, so only frames whose 12 inputs can exceed the true peak so far go through the filter. The result is that of filtering every frame.

### 2. Where it sits

- **The master**, always: what plays, after the transport's declick. While stopped it measures silence, which the gates leave out.
- **One voice**, the tapped one (the spectrum's tap, ADR 016 §4): after its gain, fades and its slots (gate, EQ, compressor, de-esser), before its pan. One clip at a time: tapping another moves the tap and starts its meter again.
- **Starting again:** both meters when a play starts, the voice's when an audition starts or the tap moves, and either on demand (record `METER`: the master, the voice or both).
- **Stopping:** record `METER_END` gives the context frame both meters stop at, inside a block too: the frames after it never count. A block cut short ends the measure; the windows move by whole blocks, so the last momentary and short-term values are those of the last whole block.

### 3. Published as energies

After each block the module publishes both readings under a sequence (`Meters` in `abi.h`, 2 × 88 bytes): energies and linear peaks, no logarithm in the module. The page reads them at display rate and converts them to LUFS, LU and dB (`lib/audio/mixer/loudness.js`).

### 4. The engine's calls (ADR 015)

- `tap('master' | clipId, 'loudness')` → `{ read(), reset() }`. `read()` gives a `Loudness`, or null while there is no mixer or, for a clip, until its meter runs.
- `measure(mix, { start, end, target })` → `Loudness`: the export's module in a worker (ADR 016 §7) plays the range with no output kept. `target` is `'master'` (by default) or a clip, measured alone, muted or not. It measures from `start` to `end` exactly, as Match loudness and the export's report compare exact ranges.
- `Loudness`: `momentary`, `shortTerm`, `integrated`, `momentaryMax`, `shortTermMax` (LUFS), `range` (LU; null before 3 s), `truePeak` (dBTP), `samplePeak` (dBFS), `seconds` measured.

### 5. Checks

- **EBU's cases**, generated in the test from their descriptions and played through the module (`dsp/tests/loudness.test.js`; the values go to `dsp/build/loudness-ebu.json`). Tech 3341 cases 1–5 and 9–14 within ±0.1 LU (worst: case 12, −22.960 LUFS for −23); true peak, cases 15–23, within +0.2/−0.4 dB (worst: case 22 −0.395 dBTP, on a burst that itself peaks at −0.24 after its low-pass); Tech 3342 cases 1–4: 10.000, 5.000, 20.000, 15.000 LU.
- **Not covered:** Tech 3341 case 6 (five channels), cases 7 and 8 and Tech 3342 cases 5 and 6 (EBU's programme files, not in the repository).
- **Against a direct computation:** a programme spread over 55 LU, gated and ranked by sorting every block: the integrated loudness within 10⁻¹¹ LU, the percentiles within half a bin.
- **The same everywhere:** the module's fixture with a voice tapped gives the same readings in Node, the native build (ASan and UBSan), Chromium and Firefox (one file, `dsp/tests/__snapshots__/fixture-meters.json`); each golden fixture is measured to the same snapshot in both browsers.
- **Exact ranges:** a measure stopped inside a block reads the same whether loud audio or silence follows, and its integrated loudness is the direct computation's over the frames before the stop; `measure()` does not hear a clip that starts 10 frames after `end`.
- **Live equals offline:** after playing a range, the master's and a clip's integrated loudness, maxima, range and peaks equal `measure()` over it, to the bit.

### Dynamics

### 6. The chain

Module code (`dsp/src/dynamics.cpp`), feed-forward, linked (one gain for both channels, from the larger), no lookahead (no latency), in ADR 017's order: source → fades → gain → **gate → EQ ⇄ compressor → de-esser** → pan. The compressor runs after the EQ or before it (`place`). Records `VOICE_GATE`, `VOICE_COMPRESSOR`, `VOICE_MAKEUP`, `VOICE_DEESSER` (ABI 7); the engine sends a slot's only when it changes, from `mix(project)`'s inserts (`insertOf`).

- **Changes while playing:** a parameter takes effect at once (the detectors' smoothing covers it); `makeup` ramps over 5 ms, like gain; a slot switching on or off, and the compressor moving, crossfade over 10 ms between what goes in and what comes out (the compressor moves with its state: it goes on from where it was). A slot that is off does not run; one switched on starts from nothing. A de-esser with no `amount` is off: the input exactly.
- **From rest** (no reduction, the gate closed) when a voice starts, a play starts, it is placed again or a loop wraps: the same in playback and in the export, which stay bit-identical. The de-esser's filters are cleared where the EQ's are; its filters count in the tail rule.
- **Smoothing ends on its target:** a smoothed value within 10⁻¹² dB of its target takes it, so a settled compressor is exactly 0 dB (under its knee with no makeup, the clip comes out bit for bit) and a closed gate exactly its depth. Detector levels under 10⁻³⁰ are 0 (the denormal guard).
- **The module's own `log`** (fdlibm's kernel; `log(1)` and `exp(0)` exact): levels in dB and gains from dB are computed per frame where a slot works, skipped where it does not (under the knee, a settled gate).

### 7. Compressor

The design of Giannoulis, Massberg and Reiss (JAES 2012), log domain, the smoothed detector after the gain computer: the level, max(|L|, |R|) in dB; the static curve, a quadratic soft knee of width `knee` around `threshold`, then 1/`ratio`; the wanted reduction smoothed by a branching one-pole (attack while it grows, release while it falls; coefficient exp(−1 / (τ · rate)), 63% of a step in τ); gain = 10^((makeup − reduction) / 20).

### 8. Gate

Two states on the linked peak level: open at `threshold`, closed 3 dB below it (fixed hysteresis) once `hold` has passed since the level was last above that; the gain moves between 0 dB and `depth`, smoothed in dB at `attack` (opening) and `release` (closing). It starts closed. The level is the samples' own: below about 10 ms, `hold` no longer bridges the dips of a low note's cycle.

### 9. De-esser

Split band, relative: a fourth-order Linkwitz-Riley crossover at `frequency` (two Butterworth sections each way; low + high is an all-pass, flat in magnitude). The high band's level against the whole band's, both linked peaks; while the high band dominates, the high band alone is turned down, up to `amount`. Its constants, in one place in `dynamics.cpp`, are start values to tune by ear:

| Constant           | Value    | Why                                                                                                                           |
| ------------------ | -------- | ----------------------------------------------------------------------------------------------------------------------------- |
| Levels' fall       | 20 ms    | they jump to each peak and fall back with this time constant: over a low voice's cycles (10 ms at 100 Hz), free between words |
| Relative threshold | −12 dB   | a vowel's high band sits 25 to 40 dB under the whole, an "s" within a few dB                                                  |
| Slope              | 1.5      | dB taken off for each dB above it, up to `amount`                                                                             |
| Attack             | 0.5 ms   | catches the start of an "s"                                                                                                   |
| Release            | 60 ms    | lets the band back without pumping on the next sibilant                                                                       |
| Floor              | −50 dBFS | under it nothing is reduced: breaths, room noise, hiss                                                                        |

### 10. Reductions and the engine's call

For the tapped voice, each slot publishes after every block the most it reduced (dB) into a ring of 256 blocks (`Reductions` in `abi.h`). `tap(clipId, 'reduction')` → `{ read() }`; `read()` gives `{ gate, compressor, deesser }`: the most gain each slot took away since the last read, in dB, 0 or below (0 for a slot that is off), or null on the read that taps the clip. The tap is the spectrum's and the clip's loudness': one clip at a time.

### 11. Checks

- **Against plain-JS references** (`tests/integration/referenceDynamics.js`, written apart from the module): each slot alone, in double precision, on noise, sine bursts and a speech-like fixture, three settings each: within 2.3 × 10⁻¹¹ (output and reduction).
- **Compressor:** settled levels on the static curve within 5 × 10⁻⁷ dB, −60 to 0 dBFS in 1 dB steps, four thresholds, ratios and knees, measured on signals of steady magnitude (a sine's level dips every cycle, so a per-frame detector holds a sine below its peak's static value); 63.2% of a step at `attack` and 36.8% left at `release`, exactly to the 4th digit; one gain for both channels (within 10⁻¹⁴); bit for bit under the knee; makeup exact (10⁻¹⁵).
- **Gate:** opens on the first frame at its threshold, stays open at −47.9 dB and closes exactly `hold` after −48.1; no chatter on ±1 dB around the threshold; exactly `depth` while closed; 36.8% of `depth` left at `attack`, 63.2% reached at `release`.
- **De-esser:** low + high flat within 4 × 10⁻⁷ dB; a 7 kHz burst over a 300 Hz tone turned down by exactly `amount`, the high band within 3 × 10⁻⁸ dB of the crossover's response, the 300 Hz tone within 5 × 10⁻⁵ dB; a vowel (300 Hz and 13 harmonics, starting over 10 ms) and a 7 kHz tone under the floor untouched; `amount` 0 a bypass.
- **In the mixer:** gate → EQ → compressor → de-esser and gate → compressor → EQ → de-esser equal the references' chain within 1.5 × 10⁻⁸ (float32 output); a slot off plays as none; two plays from 0 are the same, and so are a loop's two passes with gate and compressor (they rest at the wrap; the de-esser's filters carry on, as the EQ's); the reductions read for a tapped voice.
- **A draft:** previewed over the clip while it plays (`setPreview`), each slot heard as it changes, the clip's own again without it, and no click either way.
- **The same everywhere:** the module's fixture now has gate, compressor (both places) and de-esser; native (ASan, UBSan) and WASM give the same bytes; goldens of a dynamics project are the same in Chromium and Firefox; live capture equals the export bit for bit with all three on; switching each slot and moving the compressor while playing makes no step above the tone's own slope.

## Not decided yet

- A limiter: on the Master bus (ADR 018), not on a clip.
- Lookahead for the compressor and the gate (it costs latency, compensated by the mixer: ADR 016).
- The de-esser's constants, by ear on real voices.

## Consequences

- The Inspector's meter, Match loudness, Match target and the export's report can be wired: nothing of theirs is built here.
- **Cost**, the same module with and without the meters, master and one tapped voice, µs per 128-frame block (2667 µs at 48 kHz), Node 24 on the machine of `docs/bench/audio-engine.md`:

| Material                                                                         | Added |
| -------------------------------------------------------------------------------- | ----- |
| A song mastered loud (−3.1 dBTP), on one voice                                   | 1.5   |
| The module's fixture: 8 voices, sines near their peaks                           | 2.2   |
| Worst: a tone growing louder all the time, the true peak's filter on every frame | 4.3   |

The aim was under 1 µs; it is not met. About 0.5 µs per meter is the K-weighting, whose recursion sets the pace, with the windows and the histograms; the rest is the true peak's filter where the signal is near its peak.

- **Cost of the dynamics**, one voice, the same module (the meters stopped: their cost follows the signal the slots change), µs per block:

| Slot                         | A song | Noise | Worst                                  |
| ---------------------------- | ------ | ----- | -------------------------------------- |
| Gate                         | 0.5    | 0.8   | 1.8 (opening and closing all the time) |
| Compressor                   | 2.7    | 3.7   | 3.5 (reducing all the time)            |
| De-esser                     | 3.5    | 3.6   | 3.75 (reducing all the time)           |
| EQ, 4 bands (for comparison) | 1.5    | 1.4   |                                        |
| EQ and all three             | 8.2    | 9.5   |                                        |

Where it would pay to go further: the de-esser's crossover is four sections a frame, three as an all-pass and a high band (low + high is the all-pass, so the output is all-pass − (1 − gain) · high); the compressor's and the de-esser's `log` and `exp` per frame could run every few frames, the gain interpolated between.

- The Inspector wires the slots through their commands and reads `tap(clipId, 'reduction')` for its summaries; nothing of its is built here.
- The meters assume 48 kHz: another project rate needs the K-weighting's coefficients for it.
