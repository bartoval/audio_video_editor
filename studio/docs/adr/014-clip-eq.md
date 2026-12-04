# ADR 014 — Clip EQ

## Status

Accepted and implemented (2026-12-03). Extends the clip of ADR 008.

## Context

A mix needs effects, and the Web Audio API has nodes for most of them (`BiquadFilterNode`, `DynamicsCompressorNode`, `ConvolverNode`, `DelayNode`, `WaveShaperNode`; gate, de-esser and a true limiter need an `AudioWorklet`). The first is a parametric EQ.

The Inspector shows and edits the selected clip, and nothing else. A timeline row is not an instrument here: clips land on a row where there is room (a library song on a new row, a duplicate on the first free row below), so an effect shared by a row would change clips that have nothing in common.

## Decision

### 1. The EQ is a field of the clip

`clip.eq` is `null` (no EQ) or:

```js
{
  on: boolean,                // false = bypass
  bands: Array<{
    type: 'highpass' | 'lowshelf' | 'peaking' | 'notch' | 'highshelf' | 'lowpass',
    frequency: number,        // Hz, 20-20000
    gain: number,             // dB, -24 to 24 (shelves and peaks)
    q: number,                // 0.1-18 (peaks, notches, cuts)
    on: boolean,
    slope?: 12 | 24 | 48      // cuts only: dB per octave, 12 when absent
  }>
}
```

1 to 8 bands. A new EQ has four, all flat: low shelf, two peaks, high shelf (`project/eq.js`). A band made a cut gets a Q without a resonance peak (0.71). Split, cut and duplicate copy it into the new clips, like every other field. Clips saved before have none (`migrateProject`).

### 2. One command

`clip.setEq { clipId, eq }` sets or removes (`eq: null`) a clip's EQ; undo restores the previous one. The agent gets it like every other command (ADR 009).

### 3. Playback and export

`lib/audio/eq.js` builds the chain: one `BiquadFilterNode` per band that is on, in order (a cut: one per 12 dB per octave, with Butterworth Qs so it is -3 dB at its frequency, the band's resonance on the sharpest); with the EQ off or absent the input goes straight to the output. Web Audio takes the Q of cuts in dB, so the chain converts it; the project keeps one meaning for `q`. The chain sits between the clip's volume and pan, in playback (`Audio`), in the Inspector's preview (`ClipPreview`) and in the export (`renderMix`).

The curve is drawn from the formulas the browser uses for `BiquadFilterNode` (Audio EQ Cookbook), computed in `lib/audio/eq.js`: no audio context needed to draw. A browser test checks them against `getFrequencyResponse`.

### 4. In the Inspector

The Inspector always shows the clip's **EQ**. A clip without one shows a new, flat EQ, as if nothing were done: moving a point gives it one; **Reset** takes it away again. Its switch turns it off (bypass). It is the Inspector's first effect slot (ADR 017): closed, it shows what it does (Off, Flat, 2 bands).

- **Points:** each point sits on the curve, where its band is, also a band turned off (dashed): no point ever leaves the line. A click selects; dragging (past 3 px) moves the point with the pointer: frequency, and the gain that puts the curve there with what the other bands add (a cut, a notch or a band turned off: frequency only). The wheel changes Q; arrows move the focused point, Delete removes it. A double click on a point does nothing (two quick clicks turned bands off by accident); a band is turned on or off with its switch. Points have no tooltip: their values change while dragged, and the band's fields show them.
- **The selected band** shows its type, frequency, gain and Q as fields, its switch, **Listen** and a button to remove it. Typing is heard; leaving the field keeps it.
- **Bands:** double-clicking the curve adds a peak there (up to 8); the last band cannot be removed.
- **Listen:** holding **Listen**, or Alt-pressing a point, plays only the frequencies around that band (a band-pass in place of the filters), to find what rings or booms.
- **Spectrum:** while the clip plays, in the preview or on the timeline, what leaves its EQ is drawn under the curve (an `AnalyserNode` after the filters, its power averaged over a sixth of an octave around each point); nothing runs while nothing plays.
- **Slope:** a cut can be 12, 24 or 48 dB per octave; the field is there for every band, enabled for cuts.

Nothing appears or disappears, so nothing below moves: without a clip the EQ is there, disabled; without a selected band its fields are there, empty and disabled.

The Inspector gives the EQ two signals (ADR 012): the selected clip, and its EQ with the draft over it. The EQ changes only when they do, so the Inspector redrawing for other reasons never touches a drag. A band being dragged is heard at once through the clip (`TrackPresenter.hearEq`) and the preview; letting go puts the EQ in the Inspector's draft, with pitch, speed, volume, pan and fades: **Apply changes** keeps them in one undo step, **Cancel** drops them. Both sit in the Inspector's fixed footer, under everything they confirm, the EQ included; its header names the clip and the part of the library file it plays. The preview plays the clip through its EQ, at its volume and pan (not its fades).

## Consequences

- Effects of several clips at once (a row, or the whole mix) are another thing: they need their own panel, outside the Inspector, and a bus that sums those clips. Not decided yet.
- The next clip effects (compressor, saturation) follow the same path: a field, a chain in `lib/audio`, a command, a section of the Inspector.
- A filter costs little: at most 32 per playing clip (8 bands, a 48 dB per octave cut being 4).
- Compared with premium EQs: above about 10 kHz biquads warp the curve (a bell there is narrower than asked); fixing it needs oversampling in an `AudioWorklet`. Linear phase, dynamic EQ and mid/side are not here.
