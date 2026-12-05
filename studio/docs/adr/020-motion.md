# ADR 020 — Motion

## Status

Accepted (2026-12-04); revised the same day: what opens is elastic, what closes stays fast. Prototype: the "Studio design system" page (private to the owner): https://claude.ai/artifact/DmyAtJmt4py3L75JnqjNYw

## Context

The CSS used eleven durations (100 to 450 ms) and four curves; the first version of this ADR set three durations, no bounce. Tried on the design system page, a panel that opens and stops dead felt inert; a spring that overshoots a little and settles made the same panel feel alive, as long as it stayed short and only answered a gesture.

## Decision

### 1. Rules

| Rule                           | Meaning                                                                                                         | In Studio                                                       |
| ------------------------------ | --------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| **From where it came**         | what opens grows out of its control and goes back into it, faster                                               | popovers, the take stack from its clip, drawers, effect modules |
| **Elastic in, quick out**      | what you open or press springs: it overshoots a little and settles; what closes gathers and folds, under 200 ms | modules, popovers, play, the fader's detent at its origin       |
| **Only your gesture bounces**  | movement nobody asked for (playhead, scrolling, meters, a trace) never springs                                  | the playhead and meters are data and have no easing             |
| **Trace what you did not see** | a change not made by the user's hand lights what it touched once, then fades                                    | undo and redo, the agent, Match all, AI takes                   |
| **Sound first**                | audio never waits for a picture: it switches at once (20 ms crossfade), the control catches up                  | Before/After, takes, bypass                                     |

### 2. Tokens

In `src/styles/tokens.css`:

```css
--motion-fast: 120ms; /* press, hover, every exit */
--motion-base: 200ms; /* switch, tab */
--motion-slow: 280ms; /* drawer, section */
--motion-elastic: 380ms; /* what opens or answers a press, with a spring */
--ease-enter: cubic-bezier(0.3, 0.7, 0.4, 1);
--ease-exit: cubic-bezier(0.4, 0, 1, 1);
--ease-spring: linear(...); /* a damped spring, 16% overshoot */
--ease-spring-soft: linear(...); /* the same spring, 6% overshoot: heights, large surfaces */
--ease-gather: cubic-bezier(0.55, -0.35, 0.75, 0.2); /* closing: draws in, then folds */
```

The springs are sampled from a damped oscillator (damping 0.5 and 0.68). A browser without `linear()` (Safari before 17.2) uses the default `ease` with the same duration: no overshoot, nothing breaks. A trace fades over 600 ms: it does not move, so it is not motion. Loading indicators keep their loops.

### 3. Reduced motion

With `prefers-reduced-motion: reduce`, every motion token is `--motion-fast`, both springs become `--ease-enter`, and a component whose movement carries no meaning drops it; a trace stays as a static outline until the next action.

## Consequences

- Every transition and animation uses the tokens. `npm run lint:css` counts times written in transition and animation declarations (`rawMotion`); only the loading loops keep theirs.
- Opening takes up to 380 ms but reads as done at about 120 ms, when the spring first reaches its size; closing never waits.
- Sizes are briefly wrong while a spring settles: springs move transforms and rotations, and heights take the soft spring.

## Alternatives considered

- **Keep per-component timings:** each new component picks its own, and the app feels uneven.
- **No bounce at all (the first version):** calm, but inert; the design review asked for life in what the user opens and presses.
- **Springs everywhere:** the playhead or a scrolling list that wobbles is noise and misreports where things are.
