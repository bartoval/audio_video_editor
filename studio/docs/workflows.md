# Workflows

What a user does end to end in a Production project, and whether the design covers it (ADR 016–019; prototypes: https://claude.ai/artifact/DNeWK7oRn8XZ4HW7AzTTNU, private to the owner). Ordered by the phases of audio post-production.

✔ covered · ◐ the place exists, the how is missing · ✖ missing

| Phase | # | Workflow | | Missing |
|---|---|---|---|---|
| Editing | E1 | Put songs together and order them | ✔ | |
| | E2 | Shorten a song (radio edit) | ◐ | where it happens, ripple, the join |
| | E3 | Edit several clips at once | ✖ | multiple selection in the Inspector |
| Restoration | R1 | Noise (AI, as takes) | ✔ | |
| | R2 | Sibilance (de-esser) | ✔ | |
| | R3 | Clicks and hum | ✖ | de-click, de-hum |
| | R4 | Spectral repair (a cough, a phone) | ✖ | the spectral editor |
| Mix | X1 | Separate stems and balance them | ◐ | where the stems land (aligned, one bus each) |
| | X2 | EQ and dynamics on a clip | ✔ | |
| | X3 | Fix one moment | ✔ | |
| | X4 | A shared reverb (send and return) | ◐ | creating a send and a return bus |
| | X5 | Automation | ◐ | drawing and editing points |
| Mastering | MA1 | The Master chain (EQ, compressor, limiter) | ✖ | |
| | MA2 | Compare with a reference | ◐ | loading the reference behind Ref |
| | MA3 | Level the songs | ✔ | |
| | MA4 | Transitions between songs | ◐ | crossfade handles on the timeline |
| Delivery | C1 | Export the song or the programme | ✖ | the export dialog |
| | C2 | Export stems | ✖ | |
| | C3 | Specs (format, dither, target, markers) | ✖ | |
| Across | T1 | Ask the agent, review its proposal, accept it | ✖ | the Assistant tab |
| | T2 | Find a command (⌘K) | ✔ | |
| | T3 | Undo history, mix snapshots | ◐ | |

Later, not designed yet: recording and MIDI (a bus with a source, ADR 017), then Video editing.
