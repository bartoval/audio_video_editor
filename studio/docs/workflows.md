# Workflows

What a user does end to end in a Production project, and whether the design covers it (ADR 017–023; prototypes: https://claude.ai/artifact/DNeWK7oRn8XZ4HW7AzTTNU, private to the owner). Ordered by the phases of audio post-production.

✔ covered · ◐ the place exists, the how is missing · ✖ missing

| Phase       | #   | Workflow                                      |     | Missing |
| ----------- | --- | --------------------------------------------- | --- | ------- |
| Editing     | E1  | Put songs together and order them             | ✔   |         |
|             | E2  | Shorten a song (radio edit)                   | ✔   |         |
|             | E3  | Edit several clips at once                    | ✔   |         |
| Restoration | R1  | Noise (AI, as takes)                          | ✔   |         |
|             | R2  | Sibilance (de-esser)                          | ✔   |         |
|             | R3  | Clicks and hum                                | ✔   |         |
|             | R4  | Spectral repair (a cough, a phone)            | ✔   |         |
| Mix         | X1  | Separate stems and balance them               | ✔   |         |
|             | X2  | EQ and dynamics on a clip                     | ✔   |         |
|             | X3  | Fix one moment                                | ✔   |         |
|             | X4  | A shared reverb (send and return)             | ✔   |         |
|             | X5  | Automation                                    | ✔   |         |
| Mastering   | MA1 | The Master chain (EQ, compressor, limiter)    | ✔   |         |
|             | MA2 | Compare with a reference                      | ✔   |         |
|             | MA3 | Level the songs                               | ✔   |         |
|             | MA4 | Transitions between songs                     | ✔   |         |
| Delivery    | C1  | Export the song or the programme              | ✔   |         |
|             | C2  | Export stems                                  | ✔   |         |
|             | C3  | Specs (format, dither, target, markers)       | ✔   |         |
| Across      | T1  | Ask the agent, review its proposal, accept it | ✔   |         |
|             | T2  | Find a command (⌘K)                           | ✔   |         |
|             | T3  | Undo history, mix snapshots                   | ✔   |         |

Later, not designed yet: recording and MIDI (a bus with a source, ADR 018), then Video editing.
