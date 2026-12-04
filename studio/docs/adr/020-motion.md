# ADR 020 — Motion

## Status

Accepted (2026-12-04): tokens and migration done; traces come with the agent proposals (ADR 023). Prototype: the "Motion" artboard of the design canvas (private to the owner): https://claude.ai/artifact/DNeWK7oRn8XZ4HW7AzTTNU

## Context

The CSS uses eleven durations (100 to 450 ms) and four curves, two of them with an overshoot (the project kind picker bounces); there are no motion tokens. The design direction asks for animations that explain a state change, never decoration.

## Decision

### 1. Five rules

| Rule | Meaning | In Studio |
|---|---|---|
| **From where it came** | what opens grows out of its control and goes back into it, faster | popovers, the take stack from its clip, drawers |
| **Where you went** | changing section is a zoom: the song clip grows into the Song section; the breadcrumb shrinks it back | Montage ⇄ Song (ADR 018) |
| **Trace what you did not see** | a change not made by the user's hand lights what it touched once, then fades | undo and redo, the agent, Match all, AI takes |
| **Sound first** | audio never waits for a picture: it switches at once (20 ms crossfade), the control catches up; meters and the playhead are data and have no easing | Before/After, takes, bypass |
| **Three durations, two curves** | longer only when something travels farther; nothing moves for more than 300 ms; no bounce | below |

### 2. Tokens

Added to `src/styles/tokens.css`:

```css
--motion-fast: 120ms;   /* press, hover, every exit */
--motion-base: 200ms;   /* switch, tab, popover */
--motion-slow: 280ms;   /* drawer, section */
--ease-enter: cubic-bezier(0.3, 0.7, 0.4, 1);  /* the tabs' curve today */
--ease-exit: cubic-bezier(0.4, 0, 1, 1);
```

A trace fades over 600 ms: it does not move, so it is not motion. Loading indicators (spinners, skeletons) keep their loops.

### 3. Reduced motion

With `prefers-reduced-motion: reduce`, every motion token is `--motion-fast`, and a component whose movement carries no meaning drops it (as tabs, toasts and the new-project dialog do); a trace stays as a static outline until the next action.

## Consequences

- Every transition and animation uses the tokens; the overshoot curves and the new-project cards' staggered entrance are gone. `npm run lint:css` counts times written in transition and animation declarations (`rawMotion`); only the loading loops keep theirs.
- Every change the agent makes is visible where it happens.

## Alternatives considered

- **Keep per-component timings:** each new component picks its own, and the app feels uneven.
- **Springs and overshoot:** lively, but decoration; they also make sizes hard to read while they settle.
