# ADR 017 — Clip effect chain, Before/After and ranges

## Status

Proposed (2026-12-04). Extends ADR 014 (clip EQ) and ADR 015 (mix, previews, automation); runs in ADR 016's mixer. Prototype: the "Inspector" artboard of the design canvas (private to the owner): https://claude.ai/artifact/DNeWK7oRn8XZ4HW7AzTTNU

Built so far: the sections in signal order; the four slots (gate, EQ, compressor, de-esser), each opening on its own, with its summary, dot and switch; the compressor's Place, which moves its slot before or after the EQ; the change dots and the footer count; Before/After without Match loudness; Volume in dB (the project's gain, 0 to 1, so at most 0 dB); the level meter (the clip's and the master's momentary loudness). A dynamics slot's rows are built from its table in `project/dynamics.js` (makeup in sight, the knee and the gate's times under Advanced); its reduction meter fills from the right in `--fn-dynamics`, so it never reads as the level. Before takes the draft's preview off the clip and After puts it back: volume, pan, fades and every slot switch at once while the clip plays (the engine glides through them); pitch and speed render the audio again, so the preview starts over. Still to build: Match loudness, Range and the bus.

## Context

Studio edits existing sources. Level B, a single source or stem, needs dynamics (gate, compressor, de-esser), the EQ that exists, a fair way to compare a change with what was there, and an effect on part of a clip. ADR 014 set the path for every next clip effect: a field, a chain in `lib/audio`, a command, a section of the Inspector.

## Decision

### 1. The Inspector reads in signal order

The engine wires a clip as source → fades → gain → inserts → pan → bus (ADR 015). The Inspector follows that order, top to bottom:

```
Header    clip name · source region          [ Before | After ]   Match loudness ◯
Strip     Edits go to: [ Whole clip | Range ]   ▶ waveform with the range band
Clip      Pitch · Speed · Volume (gain into the chain) · Fades
Effects   Gate · EQ ⇄ Compressor · De-esser   (each opens on its own, each with its switch)
Output    Pan · level meter · To: <bus>
Footer    "3 changes · whole clip"                 [ Cancel ] [ Apply changes ]
```

- Modes are tabs (Before/After, Whole clip/Range, Place), options are switches (bypass, Match loudness), actions are buttons (Play, Cancel, Apply).
- Every effect row is always there; a closed row shows a one-line summary (`4:1 · −3.6 dB`). Each opens and closes on its own, so two can be compared side by side; closed, the summary says enough.
- A field that differs from the committed clip carries a dot; the footer counts them.

### 2. Fixed slots, one order choice

A clip has four slots, in this order: **Gate → EQ ⇄ Compressor → De-esser**. The compressor's `place` puts it before or after the EQ. A free insert list belongs to buses (ADR 018), not to a source.

```js
clip.gate       // null | { on, threshold, depth, attack, hold, release }
clip.eq         // ADR 014
clip.compressor // null | { on, threshold, ratio, attack, release, knee, makeup, place: 'afterEq' | 'beforeEq' }
clip.deesser    // null | { on, frequency, amount }
```

| Slot | Field | Range (new slot) |
|---|---|---|
| Gate | `threshold` | −80 to 0 dB (−45): opens there, closes 3 dB below |
| | `depth` | −80 to 0 dB (−80): how far it turns the clip down while closed |
| | `attack`, `hold`, `release` | 0.05–50 ms (1), 0–500 ms (50), 5–2000 ms (150); `hold`: how long it stays open once the level falls below where it closes |
| Compressor | `threshold`, `ratio`, `knee` | −60 to 0 dB (−18), 1–20 (3), 0–24 dB (6) |
| | `attack`, `release`, `makeup` | 0.1–200 ms (10), 10–2000 ms (100), −12 to 24 dB (0) |
| De-esser | `frequency` | 2000–12000 Hz (6500): where its high band starts |
| | `amount` | 0–18 dB (6): the most it turns the high band down; 0 is a bypass |

How each sounds, and its fixed constants: ADR 024.

- One command per slot, like `clip.setEq`: `clip.setGate`, `clip.setCompressor`, `clip.setDeesser` (`null` removes it; undo restores it). Each has its JSON Schema, with the ranges and units above; the agent uses them as they are (ADR 009). Split, cut and duplicate copy them like the EQ; projects saved before have the three slots empty (version 5).
- `mix(project)` maps the slots that are set and on to `inserts`, in slot order (ADR 015).
- No limiter on a clip: it belongs to the Master bus (ADR 018).
- Gate, compressor and de-esser are dynamics inserts of the WASM mixer (ADR 016, "Not decided yet"), not `DynamicsCompressorNode`: a saved project must sound the same in every browser.

### 3. Before/After, loudness-matched

- **Before** is the clip as committed; **After** is the Inspector's draft. Turning an effect off is a draft change like any other, so the same toggle compares wet and dry. With no draft the toggle is disabled.
- **Match loudness** (on by default): the integrated loudness (BS.1770) of both versions is measured over the part that plays (the whole clip when that part is under 3 s), and the louder one is turned down, never the quieter up, so nothing clips. The header says by how much ("After −0.9 dB to match").
- Both versions play together, in sync, as two voices of the mixer; switching swaps their gains with a 20 ms crossfade, at the same playhead. Measuring renders the clip alone with the export's module, in a worker (ADR 016 §7).

```
User        Inspector              Engine                     Worker
 │ edit ───►│ setPreview(clip, draft)►│ (After = mix + override)  │
 │          │ compare(clip,{match})──►│─ render Before, After ────►│
 │          │                         │◄─ LUFS Before, LUFS After ─│
 │          │◄─ status: −0.9 dB ──────│ louder one turned down     │
 │ Before ─►│ hear('before') ────────►│ 20 ms crossfade, same time │
```

`compare` and `hear` are proposed names for the engine interface; previews stay overrides on the mix (ADR 015 §3).

### 4. An effect on part of a clip: a range that writes automation

- The range is the time selection (session state, `uiStore`), drawn on the timeline or on the Inspector's strip.
- With **Range** chosen, an edit writes points on that parameter instead of its value: the value outside, the new value inside, short ramps at the edges (20 ms for numbers; switching an effect on or off is a 30 ms dry/wet crossfade). The points are in clip seconds, so they move with the clip (the automation shape of ADR 015: a number or `{ points: [[time, value], ...] }`).
- One command, one undo step: `clip.setInRange { clipId, range: { start, end }, fields }`.
- A value with range points carries a range mark in iris (the selection's colour); the strip shows its bands.
- Spectral repair later is the same idea with a frequency extent on the range.

## Consequences

- The Inspector grows by sections that are always present; nothing appears or disappears.
- The mixer (ADR 016) needs: the dynamics inserts, two synced voices per compared clip, a loudness meter (module code, ADR 016 §4), automation as frame-stamped parameter commands, dry/wet crossfades.
- The agent can try a change (preview) and compare it before committing, through the same calls.

## Alternatives considered

- **A free insert list per clip:** more flexible, but one more thing to manage per source, a harder schema for the agent ("insert at index 3"), and the layout changes as effects come and go.
- **Splitting the clip for a range:** the compressor's envelope and the filters' state restart at each cut (clicks, pumping), clips multiply and moving them together needs groups.
- **A separate dry/wet compare:** two meanings of "compare"; bypass as a draft change keeps one.
- **Dynamics on native nodes now:** sooner, but they sound different per browser and would change saved projects later.
