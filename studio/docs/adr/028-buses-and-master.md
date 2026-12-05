# ADR 028 — Buses and Master in the mixer

## Status

Proposed (2026-12-05). Built: the project's buses and their commands, the solo in the session, the mix, and the buses, sends and Master's limiter in the mixer; Match target on Master's limiter with the export (ADR 022 §5). Still to build: the Mixer drawer and a bus's Inspector (another session wires them to what this exposes), a bus's automation, Before/After on a bus or Master, the reference track, reverb and delay. Corrects ADR 015, ADR 016 (Not decided yet) and ADR 018 (§3, §5, §5b) where they differ.

## Context

ADR 018 groups the parts of a song in buses: stems a bus each, returns fed by sends, and Master with its chain and limiter. ADR 015's mix reserved `buses`, `output` and `sends`; ADR 016 left the mixer's buses undecided. Nothing that plays today may change: a project nobody touched must play and export as it did.

## Decision

### 1. The project

- `project.buses` is a list in the Mixer's order, Master last and always there. A bus is `{ id, name, kind: 'master' | 'bus' | 'return', gain, pan, muted, output, inserts, sends }`: gain linear, 0 to +12 dB (Master's 0 to 1); output a bus (Master's null, the speakers); inserts `{ id, type, on, ...fields }` (an EQ as ADR 014, gate, compressor without its place, de-esser, and Master's limiter); sends `{ to, gain (dB), pre }`.
- **A new Master is transparent:** a flat EQ, a compressor and the limiter (ceiling −1 dBTP), all off. The limiter is Master's alone, always last: it cannot move or go.
- **Master's fader comes after its limiter** and only turns down: the ceiling holds whatever it does; the limiter's own gain turns up.
- A clip has `output` (Master by default) and `sends: [{ to, gain }]`, taken after its chain and pan (no fader after them, so no pre or post).
- **No route loops:** a bus's output and sends, followed on, never come back to it; commands refuse such a route, naming its path.
- Limits, refused and never cut short: 64 buses (Master included), 8 effects on a bus, 8 sends a clip or a bus, a send −80 to +12 dB.
- Version 7: older projects get the transparent Master, and every clip goes to it.

### 2. Commands

`bus.add`, `bus.remove` (what went to it goes where it went, sends to it go; one undo step), `bus.rename`, `bus.setIcon` (what it carries: voice, drums, bass, guitar, keys, other, fx; none: a bus's own icon), `bus.move`, `bus.setGain`, `bus.setPan`, `bus.setMuted`, `bus.setOutput`, `bus.addInsert` (a type alone takes its defaults), `bus.setInsert` (some values), `bus.moveInsert`, `bus.removeInsert`, `bus.setSend { busId, to, gain | null, pre }`, `clip.setOutput`, `clip.setSend { clipId, to, gain | null }`. Each has its JSON Schema and one undo step. `clip.toStems` gives each stem of a separation a bus, named after it, showing what it carries (a stem's `icon`) and going where the clip went; given the same `busIds`, the song's clips share them; stems placed on rows of their own get a bus each too. Pieces of a clip (split, cut, duplicate) keep its output and sends.

### 3. Solo and the mix

- **Solo is session state** (`uiStore.soloBuses`, bus ids); `mix(project, { solo })` resolves it. With any bus soloed: soloed buses, what feeds them and what they feed are heard, and return buses with what they feed (solo-safe); the rest is left out, clips going straight to Master too.
- **Mute and solo differ for sends:** a bus muted by the user is silent at its output and its post-fader sends, its pre-fader sends still playing; one a solo leaves out (`heard: false`) sends nothing anywhere and is skipped. A clip left out is muted.
- `mix()` gives each bus `muted` (the user's), `heard`, `fed` (a clip that plays reaches it), its effects and sends, and `busOrder`: each bus after those going into it, ties by id, Master last.

### 4. The mixer

- **A voice's output is a bus** (Master, 0, by default) and its sends are records of their own; **a bus is processed in a fixed order**: what came into it summed in double (the voices by clip rank, then the buses and sends in the processing order) → its effects in their order (the voice's EQ and dynamics code) → its pre-fader sends → its gain, balance and mute → its post-fader sends → its output.
- **Master last:** its input through the transport's gain (start and stop declicks, a loop's fades), its effects, the limiter, its fader and balance, the output, the master meter. The declick comes at Master's input, not after the limiter: it goes through the limiter's delay with the audio it fades, and never raises a level.
- **Changes while it plays** ramp (gain, pan, send levels: 5 ms) or crossfade (mute, a solo, an effect switched, an output changed, a bus removed: 10 ms). Effects put in another order dip the bus to nothing over 5 ms, change order and come back over 5 ms; a send moved across the fader does the same alone. Buses start from rest at a play's start and a seek, and carry on across a loop's wrap.
- **A bus is skipped** when nothing comes into it and nothing in it rings (its filters silent, its dynamics at rest): what it would give is silence, so skipping changes nothing.
- **Levels:** each bus publishes, after its fader, the largest peak of each channel and the largest block RMS since the page last read them (`levels()`, by bus id; reading takes them). `tap(busId, 'loudness' | 'spectrum' | 'reduction')` taps a bus after its effects as it does a clip, one at a time besides Master; Master's reduction includes its limiter's.

### 5. Master's limiter

- Stereo linked, double precision, the module's own math. Per frame: the gain in (ramped); the level, the larger of the sample and of the true-peak FIR's phases on each side of it (ADR 024's filter, before any reduction); the gain that keeps it under the ceiling; a release toward 1 (its time constant `release`); the smallest of those gains over the lookahead, then their mean over the same length. A frame comes out once every gain that may apply to it has been seen, so no sample is ever over the ceiling.
- **Latency:** the lookahead (5 ms) plus the FIR's 5 frames, made a whole number of blocks: 256 frames at 48 kHz. Each output block is the input block two blocks before: the blocks' timeline frames in the master tap count it, so `heardTime()`, the picture and captures need nothing else; `status.latency` gives it (0 while the limiter is off). The export plays that much more and leaves it out, and Master's meter starts after it.
- **Off,** it is bit-transparent and adds no delay; it keeps what comes in, so that it comes on with its delay already full. Switched while it plays, the direct and the delayed sound crossfade over 10 ms: for those 10 ms the two overlap 5.3 ms apart (heard as a brief comb on sustained sound, no click), and the picture moves by the latency.
- Only it has latency: there is no latency compensation between paths.

### 6. Measured

- **Identity:** every golden unchanged; the module's fixtures (plain, automated) the same bytes; a project with buses nothing goes to, and a clip through a bus that does nothing, the same bits as without them.
- **Against a plain reference mixer with buses** (in double): a clip through a bus with fader and balance, nested buses, a send to a return, pre and post sends with the fader down and the bus muted, four solos, a bus's EQ and compressor on its summed input: within 1.4e-14. Soloing a bus lets nothing of another through a return, bit for bit.
- **Limiter** against its plain reference: within 1.6e-12. No sample over the ceiling, ever (noise at +24 dB, clipped sines, sweeps, EBU Tech 3341 cases 16 to 19); its true peak at most +0.002 dB over the ceiling; under it, the input 256 frames late bit for bit; an impulse exactly 256 frames late; the release e^−1 after its time constant (to 1e-6); THD of sines 6 dB over the ceiling (release 100 ms): 0.43% at 50 Hz, under 1e-6% at 100 Hz and 1 kHz.
- **Live:** played as the export renders it, bit for bit, with buses, sends, a bus's effects and the limiter driven, in Chromium and Firefox; the same bytes in Node, Chromium, Firefox and the native build (sanitizers clean); no click for a fader, a balance, a mute, a solo, a send, an effect switched or moved, a send moved across its fader, an output moved, a bus removed or the limiter switched; a mixer rebuilt with more memory plays the same bits after it (buses, sends, effects, the limiter, lanes); the A/V sync measure the same with the limiter on and off (in headless Chromium the two differ by −11 to +10 ms from run to run, either way: the measure's own spread); an export and a measure with the limiter on under its ceiling the same bits and length as with it off.
- **Cost** per 128-frame block (Node, a 48 kHz song): +1.1 µs fixed (Master as a bus); an empty bus +0.02; a bus with no effects +1.0; with an EQ and a compressor +3.0; the limiter +6.0; 16 buses with an EQ and a compressor each +48; the benchmark's worst, 80 clips with EQ, from 209 to 217 µs through 8 buses, 244 with an EQ and a compressor on each and the limiter (9% of the block's 2.67 ms).

## Consequences

- The Mixer drawer and a bus's Inspector are wired to these commands, `levels()`, `tap()` and `status.latency`; nothing else is needed from the model or the mixer.
- The audition (a clip heard alone) still goes straight to the output, through neither its bus nor Master.

## Alternatives considered

- **The declick after the limiter, as last:** it would have to wait the limiter's latency to fade what it fades; at Master's input it travels with its audio.
- **A lookahead of exactly 5 ms:** 245 frames of delay, so a block of output would come from two blocks of input and the time heard would need a map of its own.
- **Latency compensation for every effect:** nothing but the limiter delays, so there is nothing to compensate.
- **Buses as a record by id:** the Mixer has an order, Master last; a list keeps it.
