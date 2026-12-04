# ADR 018 — Takes

## Status

Proposed (2026-12-04). Builds on ADR 008 (clips, commands), ADR 010 (storage) and ADR 016 (Before/After, ranges). Prototype: the "Takes" artboard of the design canvas (private to the owner): https://claude.ai/artifact/DNeWK7oRn8XZ4HW7AzTTNU

## Context

AI results (noise removal, another separation, later generated variations) and replaced audio must never destroy what was there: the user hears the alternatives, keeps one, and can go back. Suno gives two takes per generation, auditioned and committed with Enter; openDAW's device browser plays each pick at once, Enter keeps and Esc restores.

## Decision

### 1. A take is other audio for the same clip

The clip keeps its place, cut, fades, volume and effects; the active take only supplies the audio. Switching takes never changes anything else, and every take is heard through the same effects.

```js
clip.takes   // Array<{ id, label, origin, audioId, source: { start, end } }>, the first is the original
clip.takeId  // the take in use
```

The exact migration of `clip.audioId` and `clip.source` into the takes is left to the implementation; `mix(project)` reads the active take's audio.

### 2. Where takes come from

- **AI operations** always add takes, never replace audio; one run adds two (for example a gentle and a strong noise removal).
- **Replacing a clip's audio** keeps the old audio as a take.
- **Duplicate as take**, to try an idea without touching the original.

### 3. Choosing: hear at once, Enter keeps, Esc restores

```
User                     Studio
 │ Remove noise ────────► two new takes, the take stack opens
 │ click Clean A ───────► heard at once from the playhead, loudness-matched (ADR 016)
 │ click Clean B ───────► heard
 │ ↵ Keep ──────────────► Clean B in use: clip.setTake, one undo step
 │   (Esc Restore) ─────► back to the take in use
```

- The **take stack** floats under the clip, one lane per take aligned in time; it covers the rows below and never pushes them.
- The Inspector lists the clip's takes with their origin and the space they use.
- A take is deleted only by an explicit command (`clip.removeTake`); nothing is cleaned up on its own.

### 4. Advanced: comp in a range

With a range selected (ADR 016), a take can be used only there; the rest of the clip keeps the take in use. One command: `clip.setTakeInRange { clipId, range, takeId }`.

### 5. Commands

`clip.addTake`, `clip.setTake`, `clip.removeTake`, `clip.setTakeInRange`, each undoable with its JSON Schema. The agent delivers AI results through `clip.addTake`.

## Consequences

- Takes are project data and their audio is stored (ADR 010): the Inspector shows the cost, and the storage panel can list unused takes.
- Split and duplicate copy the takes, like every other field.
- Snapshots of a whole section ("mix A" against "mix B") are another feature, not decided yet.

## Alternatives considered

- **A take with its own effects:** comparing takes would also compare settings, and switching would lose work on the clip.
- **Take lanes that open in the timeline:** they push the rows below while choosing.
- **AI results that replace the audio, with undo to go back:** one undo too many loses the original, and two results cannot be compared.
