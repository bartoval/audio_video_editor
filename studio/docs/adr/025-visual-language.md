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
| **Glass, one material** | What floats (tooltips, popovers, menus) is tinted glass with a blur; inside a panel, what is raised is a lighter veil and what is sunk a darker one, never a flat block. A ring of light is drawn as its own masked layer so its gradient never tints the glass | `--glass-*`, `ui/floating`, Inspector sections |
| **Buttons** | Glass by default; the primary is a neon tube, unlit while disabled, so the action is seen before it can be used | `ui/button` |
| **Faders** | A glass bar filled from the neutral value, with a lit edge; no cap. The whole bar is the handle and a drag is relative (it never jumps); Shift is fine, a double-click returns to the neutral value, the shown value can be typed | `ui/slider` (`createFader`) |
| **Lamps and LEDs** | An effect's on/off is a key with a lamp in the effect's hue; a choice of what you hear (Before/After) is keys with LEDs | `.switch--lamp`, `.tabs--keys`, `--fn-eq` |
| **Accent** | Only selection, focus, drag and the primary action. The agent's proposals (ADR 023), when built, are the one exception: an iris rim, so they are recognised at once | |

Rejected along the way: macOS window dots, iOS switches and capsule tabs; fader caps of any shape; glass windows over flat insides.

## Consequences

- `npm run lint:css` allows one `backdrop-filter` (ui/floating); other floating parts use solid or glass tokens without a blur.
- The Inspector is docked in the side panel, so it is not blurred glass: its sections are veils with a ring of light on the panel.
- Faders need layout: `createFader` wraps the input in its bar, and the value can be typed only where a `$value` is given.

## Alternatives considered

- **Glass everywhere, blurred:** costly to paint over a moving timeline, and flat parts inside looked fake beside it.
- **Keep the raised accent buttons:** a gradient pill on every primary action is what every app does.
