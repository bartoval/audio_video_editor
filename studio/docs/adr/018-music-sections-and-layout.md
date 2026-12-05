# ADR 018 — Music sections, layout and Advanced

## Status

Proposed (2026-12-04); the Production kind and the Advanced switch with the status bar's sample rate, latency and warning are built, with Music's layout until the sections come; CPU waits for the mixer to measure it. Builds on ADR 014 (rows are not tracks), ADR 015 (buses, sends, `tap()`) and ADR 017 (clip effects). Prototypes: the "Music mode", "Advanced" and "Montage" artboards of the design canvas (private to the owner): https://claude.ai/artifact/DNeWK7oRn8XZ4HW7AzTTNU

## Context

Studio does not record or produce from scratch: it works on finished songs and their stems. That is two kinds of work. **One song made of parts** (stems, cut pieces) is mixed like in a professional DAW. **Several songs** are put in order, joined and levelled, like a mastering montage or a DJ mix. Classic DAWs cover the first (one project = one song); mastering tools (Studio One's Project page, WaveLab's Montage) cover the second.

The current screens have known problems: the transport squeezes the Inspector in Music mode and sits elsewhere in Video mode; three Delete buttons are visible at once; "Project" and "Workspace" name the same thing; two warnings stay in the status bar; rows leave large gaps.

The goal is a professional DAW that does not look like one from the 2000s: every capability, fewer controls on screen at once.

## Decision

### 0. Three kinds of project

A new project is one of three kinds:

| Kind              | Hint                                                               | What it opens                                       |
| ----------------- | ------------------------------------------------------------------ | --------------------------------------------------- |
| **Music**         | Arrange and edit audio on the timeline                             | today's Music mode, unchanged                       |
| **Production**    | Edit, mix and master songs and stems, with every professional tool | the Song and Montage sections below, Advanced on    |
| **Video editing** | Put music and sound to a video, in sync                            | today's Video mode; its own section, designed later |

The rest of this ADR describes Production. Recording and MIDI come later, also in Production (section Consequences).

### 1. Two sections, one shell

- **Song**: one song, its parts and stems, the Mixer.
- **Montage**: several songs as clips, the transitions between them, their loudness.
- Opening a song clip (double click, or **Open song** in the Inspector) enters its Song section; the breadcrumb `Project / Montage › Song` goes back. A song can also be opened alone, without a montage, and used in one later.
- **Song is how it sounds, Montage is when and how long.** Stems, effects and repairs are edited in Song; order, cuts, length and transitions in Montage.
- How a montage clip holds a song (a clip whose audio is a song) is a project-model change with its own ADR. Clips of the same song share it: pieces cut from one song, or the song placed twice, all play its Song section, and an edit there changes them all. An independent copy is **Duplicate as new version**.

### 2. The shell

```
┌ header: breadcrumb · Search commands ⌘K · Advanced ◯ · Export ──────────────┐
├ Library | Inspector ─┬ transport: ▶ time · tempo · master meter · drawer ────┤
│ edits the selected   ├────────────────────────────────────────────────────────┤
│ object (clip or bus) │ timeline (rows are positions, ADR 014)                 │
│                      ├────────────────────────────────────────────────────────┤
│ [Cancel] [Apply]     │ drawer: Mixer (Song) · Transitions & loudness (Montage)│
├ status bar (neutral) ┴────────────────────────────────────────────────────────┤
```

- **The transport is always under what it plays**, in Music and in Video (2026-12-05; it was on top of the timeline): at the top of the side column, under the video when there is one, over the Library and Inspector. Too narrow for its timecode beside the buttons, it puts one over the other (a container query on the player).
- **One layout for every project** (2026-12-05): the side column (the transport, then Library over Inspector, one open at a time) beside the timeline at full height, which follows the column's width (its zoom limits too). A Video project adds its video at the top of that column, as wide as the column and as tall as its shape; no layout code sizes panels, each follows the room it is given. The side column is sized by dragging the gap beside it (`ui/splitter`: also arrow keys, a double click gives back the layout's width); the width is kept on this device across visits (`localStorage`, `services/layoutPreferences.js`), within the window it opens in; the others adapt.
- **The Inspector edits the selected object**: a clip, or a bus picked in the Mixer.
- **One place per command:** a bus's fader, mute and solo are in the Mixer; its effects (a free list) and sends are in its Inspector; everything about a clip is in the clip's Inspector.
- **The command palette** (⌘K) reaches every command by name, with its shortcut.

### 2b. Several clips at once

- **Selecting:** Shift-click adds or removes a clip, dragging a rectangle takes every clip inside it, **Select corresponding** takes every piece of the same song or every clip of the same stem (Ardour's corresponding regions). The selection is session state (`uiStore`).
- **The Inspector of several clips** shows a value they share, and "—" where they differ. Dragging a control is relative (each clip moves by the same amount, so their differences stay); typing a value sets it on all of them.
- **Effects:** only their switches (mixed when on for some) and **Copy effects from** one clip to all; a detailed edit (EQ bands) is one clip at a time.
- **Apply** sends one transaction of each clip's commands: one undo step.

### 2c. History and mix snapshots

- **History:** a popover from the header lists the committed steps, each marked as the user's, the agent's or the AI's (icon and word, not colour alone); clicking a step undoes back to it. Undo and redo keep their shortcuts.
- **Snapshots** (Advanced, in the Mixer's header): a named copy of a song's settings (clip effects, buses, sends, automation, Master), not its audio or cuts. **Compare** plays two snapshots loudness-matched at the same position; **Recall** applies one as one command, one undo step.

### 3. Song: the Mixer

- A drawer under the timeline, closed by default, opened from the transport. One strip per bus, then Master.
- **Built** (2026-12-05): the drawer and its strips (what the bus carries as an icon, picked from it, a separation's stems' set by their stem; name, a standing fader in dB with its marks and a meter of each channel's peak after the fader, read from the engine once a frame while the drawer is open, Mute, Solo; a menu to rename or remove a bus, Master has none), **+ Bus**, and the clip's **To:** in its Inspector's Output (buses and Master; through the draft, kept by Apply). Solo is session state (`uiStore.soloBuses`): `mix(project, { solo })` mutes what it leaves unheard, and the strips it leaves unheard are faded. Still to come: pan and sends in the strip (Advanced), and picking a bus for its Inspector.
- **Separating a song** starts from its Stems button in the library, in sight on its row (amber, `--fn-stems`). The first time, while the model is not on the device, a dialog says what it will do (the stems replace its clips on the timeline, or go on rows of their own), the model's download and, without WebGPU, that it runs on the CPU, slower (ADR 026); afterwards it starts at once. There is no engine to choose. Once made, the stems take the place of each of the song's clips on the timeline (`clip.toStems`: the first in the clip's row, the others in new rows below, each as the clip was, one undo step), or go on rows of their own when the song is not there yet. In the library they are listed under their song, open at first and closed from the same button ("4 stems", green once made, amber while still to make), each with a dot in its hue and only its own name: the song's format and length are not repeated. A song made into stems counts as gone: it keeps its file only so that Undo on the timeline can bring it back, and its row only heads its stems (no play, no menu, not counted). Selecting or dragging it takes its stems, and it goes with the last of them; Add and Delete say how many they act on.
- Stems placed from one separation get one bus each (Vocals, Drums, Bass, Other), on the timeline and on rows of their own; pieces cut from a stem stay in its bus. Any clip's output is its **To:** field in the Inspector, Master by default.
- Buses, outputs and sends, solo and Master's limiter are ADR 028's. Solo is session state; a solo leaves out what it does not hear (sends before the fader included), where a mute keeps a bus's pre-fader sends playing. The limiter lives on Master.
- **Separating stems** shows its progress on the clip while work goes on. The stems land aligned with the original, one row and one bus each; the original stays, muted, on the row above as the reference (Solo compares it with the stems' mix). Advanced adds a **Residual** stem: the original minus the sum of the stems, so nothing the separation missed is lost.
- **Sends** come from a clip or a bus: **+ Send** in the Inspector's Output picks a return bus, or **New return** (Reverb, Delay) creates the return bus, its effect and a send at −12 dB in one step. The send level is in the Inspector and, in Advanced, in the strip; pre or post fader is Advanced. Return buses sit before Master in the Mixer.

### 3b. Automation

- A clip's lane opens under the clip and moves with it (the rows below move down, on request only); a bus has no row, so its lanes sit in a fixed area at the bottom of the timeline, on the same time scale. One lane per object at a time; its header picks the parameter.
- A lane is opened from the **automate** mark next to a value in the Inspector (Advanced), or appears with its points after an edit in a range (ADR 017).
- Click adds a point; dragging moves it (time and value, snapped to the grid, Shift for fine); a rectangle selects points; Delete removes them. Each drag is one command on release, one undo step, not through Apply: `clip.setAutomation { clipId, param, points }`, and later `bus.setAutomation`. The mixer reads the lanes itself (ADR 027).
- Writing automation by moving a control while playing comes later.

### 4. Montage: transitions and loudness

- The drawer holds **Transitions** (for each pair of songs that touch: cut, crossfade with length and curve, or gap) and **Loudness per song** (integrated, against a target).
- **Match all to −14** sets each song clip's volume, in one transaction: visible in its Inspector, undone in one step. No hidden correction.
- A song clip's Inspector shows tempo and key, volume and fades, effects (ADR 017) and its loudness.
- **Shortening a song** (a radio edit): the song clip shows its parts as markers (Intro, Verse 1, Chorus 1…), set by hand first and detected later; clicking one selects it on the bar grid; Delete removes it and ripples everything after it, on every row, to the left; the join gets a short crossfade on the downbeat and appears in Transitions like any other. Needs the song's beat grid (its tempo and first downbeat).

### 5. Meters

- **Master** is always in the transport: two bars and the loudness number. A click opens a popover: integrated, short-term, true peak, loudness range, target (Streaming −14, Broadcast −23).
- **Buses** in the Mixer, **a clip** in its Inspector's Output. Meters use `--fn-volume`. The Mixer's strips read every bus's levels at once (`levels()`, ADR 028); a bus's or a clip's loudness, spectrum and reductions come from `tap()` (ADR 015), module code (ADR 016 §4).

### 5b. Mastering

- **The Master chain:** a new Master starts with EQ → Compressor → Limiter (ceiling −1.0 dBTP), all three off, so a new project sounds as it did. Effects can be added before the limiter; the limiter stays last. Master's fader comes after it and only turns down; the limiter's gain turns up (ADR 028).
- **Target** (Streaming −14, Broadcast −23, or a number) in Master's Inspector; **Match target** sets the gain into the limiter to reach it: one command, one undo step.
- **Before/After** (ADR 017) works on Master too, loudness-matched.
- **Reference:** Master's Inspector picks one library file (several in Advanced). **Ref** in the transport switches to it at the same position, loudness-matched; it bypasses the Master chain and never reaches the export.
- **Fades and crossfades on the timeline:** handles at a clip's top corners set its fades; on an overlap, dragging the edges sets the crossfade's length and dragging its middle its curve; a double click opens its row in Transitions. Each drag is one command on release.

### 6. Advanced

A switch in the header, **on by default**. It adds controls where they belong and never moves or removes one:

| Area       | Advanced adds                                                                                                |
| ---------- | ------------------------------------------------------------------------------------------------------------ |
| Transport  | snap, Mono, **Ref** (a reference track, loudness-matched as in ADR 017), short-term / integrated / true peak |
| Timeline   | the automation lane of the parameter being automated                                                         |
| Mixer      | insert slots, sends, pan and width, dB scale and peak, phase invert, return buses                            |
| Montage    | tempo, key and loudness on clips, true peak, bass swap, tempo ramps, exact gaps, track markers               |
| Status bar | CPU, sample rate, latency; a warning while playback falls behind                                             |

### 7. Fixes

- The status bar is neutral; the GPU and free-space warnings show when they matter (starting stems, space running low).
- One word, **Project**; "Workspace" goes.
- Delete lives in each object's menu (project, library item), for that object only, never as three buttons at once. What is selected in the library goes with Delete selected in its list header, always there, usable once something is selected. A clip keeps the Delete tool and the Del key until clips get a menu.
- Music rows are 60 px.

## Consequences

- Session state gains the open section, the open drawer and Advanced (`uiStore`).
- The Inspector becomes "the selected object's panel": its presenter picks a clip or a bus view.
- The project gains buses, outputs and sends (ADR 015 already reserves them) and, with its own ADR, songs inside a montage.
- `ProjectKind` (`services/api.js`) gains `production`, with its entry in `App`'s `LAYOUTS`; the new-project picker shows three choices.
- Recording and MIDI fit without tracks: a bus gets a source (an audio input, or an instrument that MIDI clips play), and a recording loop adds takes (ADR 019). Their controls (arm, monitoring, latency) are Advanced.

## Alternatives considered

- **Tracks with their own state:** rows would change clips that have nothing in common (ADR 014); buses group by choice instead.
- **The Mixer as a side-panel tab:** too narrow for more than three strips and it hides the Inspector.
- **Two layouts, simple and advanced:** two ways to do one thing, and things that move when the switch changes.
- **One kind of section for everything:** a montage of songs and the parts of one song would mix in one timeline, which is what made the first layout confusing.
