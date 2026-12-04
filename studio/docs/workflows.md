# Workflows

What a user does end to end, and whether the design covers it (ADR 016–019; prototypes: https://claude.ai/artifact/DNeWK7oRn8XZ4HW7AzTTNU, private to the owner).

✔ covered · ◐ the place exists, the how is missing · ✖ missing

## Song (one song)

| # | Workflow | | Missing |
|---|---|---|---|
| S1 | Import a song and separate its stems | ◐ | where the stems land (aligned, one bus each) |
| S2 | Clean a stem (de-esser, gate, AI noise removal) | ✔ | |
| S3 | Fix one moment | ✔ | |
| S4 | Balance the stems (fader, mute, solo) | ✔ | |
| S5 | A shared reverb (send and return) | ◐ | how a send and a return bus are created |
| S6 | Automation (ride the vocal in the chorus) | ◐ | drawing and editing points |
| S7 | Compare with a reference track | ◐ | loading the reference behind Ref |
| S8 | Change the whole song's tempo or key | ✖ | today only per clip |
| S9 | Export the song or its stems | ✖ | the export dialog |

## Montage (several songs)

| # | Workflow | | Missing |
|---|---|---|---|
| M1 | Put songs together from the library | ✔ | |
| M2 | Transitions between songs | ◐ | crossfade handles on the timeline |
| M3 | Level the songs | ✔ | |
| M4 | Match tempo and key between songs | ◐ | beat matching |
| M5 | Shorten a song (radio edit) | ✖ | in Montage or in Song? |
| M6 | Fix a song and come back | ✔ | |
| M7 | Master and export (whole programme, songs apart, markers) | ✖ | the export dialog |
| M8 | The same song twice | ✖ | shared or copied (ADR 017) |

## Both

| # | Workflow | | Missing |
|---|---|---|---|
| X1 | Ask the agent, review its proposal, accept it | ✖ | the Assistant tab |
| X2 | Find a command | ✔ | |
| X3 | Edit several clips at once | ✖ | multiple selection in the Inspector |
| X4 | Undo history, mix snapshots | ◐ | postponed |
| X5 | Free space (takes, renders) | ◐ | where the command lives |

Next, in order: M5 (it decides how the two sections share editing), export (S9, M7), the agent (X1).
