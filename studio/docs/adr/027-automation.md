# ADR 027 — Automation

## Status

Proposed (2026-12-05). Built: the model, the commands, the mix and the mixer. Still to build: the time selection, the Range tab and the lanes on the timeline (ADR 017 §4, ADR 018 §3b), a bus's automation (with the buses), writing by moving a control while playing. Corrects ADR 015, ADR 016 (Not decided yet), ADR 017 §4 and ADR 018 §3b where they differ.

## Context

A clip has one value per parameter. An edit in a range (ADR 017 §4) and a drawn lane (ADR 018 §3b) need values that move over a clip's time, heard the same live and offline, in every runtime, and staying on the same sound through trims, splits and speed changes.

## Decision

### 1. The model

- `clip.automation: Record<param, Array<[sourceSeconds, offset]>>`, `{}` by default (project version 6; older projects get `{}`).
- **Points in seconds of the library audio:** clip time = (source time − `source.start`) × stretch. A trim, a split, a cut, a slip or a change of speed leaves each point on its sound; split, cut, duplicate and trim copy the lanes as they are.
- **A number's lane is an offset from the clip's value**, in its parameter's scale: dB for gain (×10^(x/20)), octaves for the de-esser's frequency (×2^x), added for the rest. Changing the clip's value moves the whole curve. **A switch's lane holds absolute steps**, 0 or 1.
- Linear between points; the first holds before them, the last after. The value is kept in its range when it is evaluated.
- **What can be automated** (`AUTOMATABLE`, `project/automation.js`): gain, pan, the four switches (`eq.on`, `gate.on`, `compressor.on`, `deesser.on`), the gate's and the compressor's numbers (makeup included), the de-esser's frequency and amount. Not: pitch and speed (they render the audio again), fades, the compressor's place, single EQ bands (no stable id). Its order, `AUTOMATION_PARAMS`, is the mixer's numbering (`abi.h`, `AutomationParam`).

### 2. Commands and selectors

- `clip.setAutomation { clipId, param, points | null }`: an automatable parameter whose slot is there, points in time order (one per time), finite numbers, a switch's 0 or 1, at most 1024 points; null removes the lane.
- `clip.setInRange { clipId, range: { start, end }, fields?, offsets? }`, range in timeline seconds: for each parameter a plateau over the range within the clip, joined to the curve as it was by ramps of 20 ms of timeline time lying **outside** the range; a switch steps at the range's edges (the mixer crossfades). `fields` are in the clip's units (gain linear, a switch true or false), `offsets` in the lane's. Points that shape nothing are dropped; a lane that moves nothing goes, so the clip's own value inside a range clears it there. One undo step.
- Limits are refused by the command, never truncated. Removing a slot removes its lanes; undo brings them back.
- Selectors: `automationAt(clip, param, time)` (the value heard, a switch as a boolean), `sourceToTimeline`, `timelineToSource`, `sourceToClip`, `clipToSource`. A lane is drawn from `clip.automation[param]` at `sourceToTimeline(clip, t)`, its value `valueOf(base, offset, scale)`; a drag sends one `clip.setAutomation` on release, its times through `timelineToSource` and its values through `offsetOf`.

### 3. The mix and the mixer

- `ClipMix.automation` carries the lanes in clip seconds, as offsets: the module computes the exponentials, the same bits in every runtime. A slot whose switch has a lane is in `inserts` even when off, is sent as on, and runs all the time. Drafts carry their lanes through `setPreview`, so Before/After compares them.
- **Shared memory:** the engine writes a voice's lanes (`VOICE_LANES`, ABI 9: per lane its parameter, its points, its range, then `[frame, offset]`, whole frames from the clip's start) into the mixer's memory when they change, sends them in the voice's group, and frees the old block once the mixer has applied that group. A rebuilt mixer gets them again; the export's plan ships them as data the worker writes into its own memory.
- **Stateless, on a grid:** a lane is read on a grid of 16 frames counted from the first frame of the voice's audio file (its offset), never from the mixer's blocks, so a clip split anywhere reads its lanes as the whole clip did. Gain, pan and makeup move in a straight line from node to node, frame by frame, on top of the clip's own values (which still ramp when changed live); the other numbers hold their node's value for its 16 frames, and a slot is set again only when one changes.
- **A switch** is heard through the share of the last 30 ms it was on: a linear dry/wet crossfade of 30 ms from its step's frame. Its slot ran all along, so a gate switched on inside a word is already open.
- **Lanes changed under the playhead** (a draft, an undo): each moving value ramps from what was heard to the new lanes' value, over 5 ms (a switch over 30 ms).

### 4. Measured

- Against a plain JavaScript reading: every parameter within 1e-9. A clip moved by 37 frames, a play started inside it, a clip split at two frames off the grid: the same bits. Each switch: within 1e-6 of off + share × (on − off).
- The module's fixture with lanes on every parameter: the same bytes in Node, the native build (ASan and UBSan), Chromium and Firefox; goldens of an automation project.
- In the browsers: played live, the same bits as the export; `measure()` of a clip 6 dB down all through: −6.0 LU; Before/After with a draft 6 dB down in a range: null outside it (± 20 ms and a cell), −6 dB inside within 1e-6; a lane swapped under the playhead: no click (a step of 0.34 without the ramps).
- Cost per 128-frame block (Node, one voice, lanes moving all the time): no lanes +0.1 µs; a gain lane +0.7; a pan lane +2.1 (its equal-power gains each frame); the de-esser's frequency moving +0.9; ten lanes on a voice with the EQ and the three dynamics +5.9 (from 8.9 to 14.8).

## Consequences

- The Inspector and the timeline wire the time selection, the Range tab and the lanes to these commands and selectors; nothing else is needed from the model or the mixer.
- A split of a clip with automated dynamics still restarts their state at the cut, as without automation; its gain and pan are the same bits.
- A bus's automation reuses the lanes and the mixer's reading, in timeline seconds.

## Alternatives considered

- **Absolute values:** a change of the clip's value would leave the curve where it was; offsets keep "the clip's value" the one control and a lane its shape.
- **Points in clip seconds** (ADR 015, ADR 017 §4): a trim or a slip moves the sound under them.
- **Frame-stamped parameter records** from the engine (ADR 016, ADR 018 §3b): they depend on the main thread's timing and on where blocks fall, so playback and the export would differ.
- **Values resolved in JavaScript:** each browser's exponentials differ in their last bits.
- **A grid from the clip's first frame:** a split off the grid moves the second half's cells; counting from the file's frame keeps them where the whole clip had them.
