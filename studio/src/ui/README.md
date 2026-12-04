# UI components

Studio's component library, one folder per component (`waveform/Waveform.js`, `waveform.css`, `__tests__/`).

- Data in, events out: no stores or services inside components.
- Public API as JSDoc types.
- Semantic tokens only; `destroy()` cleans up everything.
- The look lives here and in the tokens (ADR 025). A component gives its elements a role (`surface surface--window`, `--card`, `--well`, `--clip`, `--floating`) and a variant or size (`button--primary`, `button--play`, `button--lg`), and only lays them out.
