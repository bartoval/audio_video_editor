# ADR 024 — Loudness and dynamics in the mixer

## Status

Proposed (2026-12-04). The loudness part is built; the dynamics part comes next. Extends ADR 016 §4 (taps, meters as module code); used by ADR 017 (Match loudness, the level meter), ADR 018 (Match target) and ADR 022 (the export's report), which wire it.

## Context

Web Audio has no loudness or true-peak meter (ADR 015). Match loudness, Match target and the export's report all need one, the same in every browser, and the same live as offline: what the meter reads after a play must be what a measure of that range gives.

## Decision

### 1. What it measures

ITU-R BS.1770-5, EBU Tech 3341 (meter) and Tech 3342 (loudness range), in the module (C++ → WASM, double precision, IEEE operations only: ADR 016 §5), `dsp/src/loudness.cpp`:

- **K-weighting** with the standard's coefficients for 48 kHz, the project's rate (ADR 015): the meter assumes it. Direct form I.
- **Channels:** left and right, weight 1.0 each. The meter measures the stereo the mixer plays: a 5.1 file is measured as it is folded down (ADR 016), not with the standard's surround weights.
- **Momentary** (400 ms) and **short-term** (3 s), and the most each reached; **integrated** (400 ms gating blocks every 100 ms, absolute gate −70 LUFS, relative −10 LU); **loudness range** (short-term values every 100 ms, gates −70 LUFS and −20 LU, 10th to 95th percentile, ranks rounded as Tech 3342's reference does); **sample peak**; **true peak** (4× over-sampling through Annex 2's 48-tap filter, as four phases of 12).
- **Histograms, not lists:** gating blocks and short-term values are counted in bins of 0.01 LU (−70 to +10 LUFS), grouped by 1 LU, so an hour costs what a minute does. A value within 0.005 LU of a relative threshold may fall on either side of it; the integrated loudness averages the blocks' exact energies.
- **True peak where it can rise:** a phase gives at most its inputs' largest magnitude times its gain, so only frames whose 12 inputs can exceed the true peak so far go through the filter. The result is that of filtering every frame.

### 2. Where it sits

- **The master**, always: what plays, after the transport's declick. While stopped it measures silence, which the gates leave out.
- **One voice**, the tapped one (the spectrum's tap, ADR 016 §4): after its gain, fades and EQ, before its pan. One clip at a time: tapping another moves the tap and starts its meter again.
- **Starting again:** both meters when a play starts, the voice's when an audition starts or the tap moves, and either on demand (record `METER`: the master, the voice or both).
- **Stopping:** record `METER_END` gives the context frame both meters stop at, inside a block too: the frames after it never count. A block cut short ends the measure; the windows move by whole blocks, so the last momentary and short-term values are those of the last whole block.

### 3. Published as energies

After each block the module publishes both readings under a sequence (`Meters` in `abi.h`, 2 × 88 bytes; ABI 6): energies and linear peaks, no logarithm in the module. The page reads them at display rate and converts them to LUFS, LU and dB (`lib/audio/mixer/loudness.js`).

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

## Not decided yet

The dynamics: compressor, limiter, gate and de-esser as insert types (ADR 015, ADR 017), with the meters' gain reduction.

## Consequences

- The Inspector's meter, Match loudness, Match target and the export's report can be wired: nothing of theirs is built here.
- **Cost**, the same module with and without the meters, master and one tapped voice, µs per 128-frame block (2667 µs at 48 kHz), Node 24 on the machine of `docs/bench/audio-engine.md`:

| Material | Added |
|---|---|
| A song mastered loud (−3.1 dBTP), on one voice | 1.5 |
| The module's fixture: 8 voices, sines near their peaks | 2.2 |
| Worst: a tone growing louder all the time, the true peak's filter on every frame | 4.3 |

  The aim was under 1 µs; it is not met. About 0.5 µs per meter is the K-weighting, whose recursion sets the pace, with the windows and the histograms; the rest is the true peak's filter where the signal is near its peak.
- The meters assume 48 kHz: another project rate needs the K-weighting's coefficients for it.
