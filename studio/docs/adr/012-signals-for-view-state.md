# ADR 012 — Signals for view state

## Status

Accepted (2026-12-03). Changes the MVP contract of ADR 001: views read state from signals. Views on `setState()` move over one at a time.

## Context

Stores (ADR 002) notify every subscriber on every change. Each presenter then compares old and new values by hand and calls the view's `setState()`, and the view redraws everything it owns. This repeats in every component, it is easy to get wrong, and it redraws more than changed. A framework (React, Solid, Svelte) would fix it, but it would add a dependency and a render scheduler next to the `requestAnimationFrame` loops (ADR 001).

## Decision

Use our own signals in `src/lib/signal.js` (no dependency): `signal`, `computed`, `effect`, `batch`, `untracked`, and `fromStore`, which wraps a store.

- The presenter builds signals from the stores (`fromStore`, `computed`) and passes them to the view's constructor.
- The view binds them to the DOM with `effect()`, one effect per piece of DOM, and disposes them in `destroy()`. It still never imports stores or services and still reports through callbacks.
- Stores, commands and the project model do not change.
- Each frame (playhead, meters, waveforms) is still drawn from `requestAnimationFrame`, not from effects.

## Consequences

- Only what changed updates; the manual compare-and-`setState` code goes away.
- One more concept to learn: one file, most of it comments.
- Effects run synchronously after a write, or after the outermost `batch`. An effect that keeps changing what it reads is stopped with an error.
- An effect that is not disposed keeps its stores subscribed, so a view that skips `destroy()` leaks.
