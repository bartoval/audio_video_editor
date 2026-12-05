# ADR 025 — Visual language

## Status

Accepted (2026-12-04). Prototype and the choices made on it: the "Studio design system" page (private to the owner): https://claude.ai/artifact/DmyAtJmt4py3L75JnqjNYw. Motion is ADR 020.

## Context

Studio looked like most dark web apps: grey raised pills, an accent gradient on every primary button, a round knob on every slider. The review asked for something modern, lively and not generic, with depth, without looking like macOS or iOS, and with controls that are easy to grab.

## Decision

| Area | Decision | Where |
|---|---|---|
| **Surfaces** | A wider ladder, so depth reads: app `#0e0f12`, inset `#15161a`, panel `#202227`, raised `#33363d`, hover `#3c4047` | `--surface-*` |
| **Type** | Five roles, set as `font`: title 15/20 600, heading 12/16 600, label 13/18 500, value 13/18 mono, body 13/20 | `--type-*` |
| **Heights** | Controls are 24 (dense rows), 32 (default) or 36 (a panel's main control) | `--control-*` |
| **Glass, one material** | What floats (tooltips, popovers, menus) is tinted glass with a blur; inside a panel, what is raised is a lighter veil and what is sunk a darker one, never a flat block. A ring of light is drawn as its own masked layer so its gradient never tints the glass | `--glass-*`, `ui/surface` |
| **Surfaces by role** | A component picks a role and composes no background, border or shadow of its own: `window` (player, side panel, timeline), `floating`, `card` (a group in a window), `raised` (a group that must stand out of its window, brighter), `well` (what is sunk: fader tracks, waveforms, the tool bar), `clip`. A window's rim is a violet neon tube with a faint halo (2026-12-05) | `ui/surface`, `--glass-window-rim`, `--glow-lit` |
| **Clips** | Glass in the hue of their row (six hues in turn, by place), the waveform in the same hue with a faint glow; selected, a neon ring; muted, hatched and grey. The Inspector shows the clip's waveform in its hue | `.surface--clip`, `--track-hue-*`, `clipHue()` |
| **Playhead** | A lit knob on a line of light; the player's bar leaves a trail up to its knob | `--accent-neon-knob`, `-line`, `-trail` |
| **Buttons** | Glass by default; the primary is a neon tube, unlit while disabled, so the action is seen before it can be used. A toggle that is on is a lit tube too, in the accent; a toggle whose on means something of its own (a bus's Mute, its Solo) is lit in its hue (`--tinted`, `--fn-mute`, `--fn-solo`). Every play is the same `--play`: it squashes when pressed, springs back with a ring of light, and burns brighter while playing | `ui/button` |
| **Faders** | A glass bar filled from the neutral value, with a lit edge; no cap. The whole bar is the handle and a drag is relative (it never jumps); Shift is fine, a double-click returns to the neutral value, the shown value can be typed. Standing (`vertical`) on a mixer strip, rising upwards; standing, it can carry marks (`scale`) and a level meter per channel (`channels`, `level()`) beside it, on its own axis | `ui/slider` (`createFader`) |
| **Lamps and LEDs** | An effect's on/off is a key with a lamp in the effect's hue; a choice of what you hear (Before/After) is keys with LEDs. On, its faders and curve take that hue; off, its body is grey and faded, still settable | `.switch--lamp`, `.tabs--keys`, `--fn-eq`, `--fn-gate`, `--fn-compressor`, `--fn-deesser` |
| **Markers and zoom** | Their own hue, amber: the markers' lane is a lit tube with its pins inside; the minimap's view of the screen is lit the same way | `--fn-marker`, `--fn-zoom` |
| **Meters** | A level fills a well from the left in `--fn-volume`; what an effect takes away fills from the right in the effect's hue, so the two never read alike | `ui/meter` (`createMeter`) |
| **States** | Disabled (cannot be used now) and off (not heard or not chosen, still settable) are one opacity each, applied once on the whole part; lit (chosen, hovered choice, a window's rim) is the violet edge with its halo. `lint:css` counts opacities written by hand (`rawOpacity`) | `--state-disabled`, `--state-off`, `--glow-lit` |
| **Accent** | Selection, focus, drag, the primary action and the windows' rims. The agent's proposals (ADR 023), when built, need a mark of their own: an iris rim no longer sets them apart | |

Rejected along the way: macOS window dots, iOS switches and capsule tabs; fader caps of any shape; glass windows over flat insides.

## Consequences

- `npm run lint:css` allows one `backdrop-filter` (`.surface--floating`). In components it counts selectors that restyle a ui class (`uiOverrides`) and materials composed by hand (`rawSurfaces`), and everywhere font sizes written in px or rem (`rawFontSizes`) and opacities written by hand (`rawOpacity`): those budgets may only go down.
- A component never adds a `::before` to an element with a ringed role (window, floating, card, clip): the ring is drawn there.
- The Inspector is docked in the side panel, so it is not blurred glass: its sections are cards on the window, side by side when it is wide (from 720 px, a container query): Clip over Output, which takes the column's height, beside Effects; from 1100 px the effects take three fifths of the width (Output is too short for a column of its own).
- Faders need layout: `createFader` wraps the input in its bar, and the value can be typed only where a `$value` is given.

## Alternatives considered

- **Glass everywhere, blurred:** costly to paint over a moving timeline, and flat parts inside looked fake beside it.
- **Keep the raised accent buttons:** a gradient pill on every primary action is what every app does.
