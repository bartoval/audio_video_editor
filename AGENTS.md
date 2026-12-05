# Studio

## Setup

- Node 22.12+ (24 LTS recommended). For local development, run `npm install` in `studio/`. CI uses `npm ci`.
- Go 1.26+ for `server/`. Running both: `README.md`.

## Overview

- Browser-based video/audio editor. `studio/` is the app (vanilla JS ES modules, Vite, no framework); `server/` is an optional local helper (ADR 013): stems with CUDA and the agent bridge, nothing stored. Don't add other server features; the work goes into the browser.
- The browser owns every project (local-first): projects, audio, renders, peaks and thumbnails live in IndexedDB (`studio/src/services/local/`).
- The project (rows, clips, markers, bpm) lives in one store, `studio/src/project/`, and changes **only** through typed commands: `project.execute`, `project.transaction`. Commands validate their input, return a reason when they cannot run, and can be undone. A feature that edits the project starts with its command and the command's JSON Schema.
- Session state (active tool, snap, SuperZoom) is in `uiStore`. Time, playing state and length belong to `MasterClock`; `playbackStore` mirrors it and never drives it.
- Components are MVP: presenters read stores and send commands; views only render and call back. A drag previews on screen and sends one command on release; the Inspector keeps a draft and sends it in one transaction on Apply changes.
- Audio rendered at a stretch or pitch is a cache keyed by audio, region, stretch and pitch; it is never part of the project.
- Map of state and flows: `studio/docs/architecture.md`. Decisions and their reasons: `studio/docs/adr/`. Read the ADR of an area before changing it.

## Testing

Run every check before calling a change done; CI runs them all.

### Unit (Vitest)

`npm test` in `studio/`, or one file: `npx vitest run src/project/__tests__/store.test.js`

- Tests sit next to the code in `__tests__/`. Prefer the real project store over mocks for anything that edits the project.

### Integration (browser)

`npm run test:integration`

- Needs Playwright's Chromium and Firefox (`npx playwright install chromium firefox`; Firefox runs the mixer module's goldens, the import and the rings; in CI it gets a sound server of its own, without which its AudioContext never runs). With another Chromium revision installed: `CHROMIUM_PATH=<chrome-headless-shell> npm run test:integration`.

### Smoke (built app)

`npm run test:smoke`: builds, serves the build with `vite preview`, plays a clip through the WASM mixer and exports it. Catches what only the build can break (bundled workers and worklets).

### Visual

`npm run visual:check` with both servers running; `npm run visual:baseline` to record. Baselines are local (`.visual/`).

### In the app

- A change the user can see (UI, playback, export) is also tried in the running app, not only in tests. Say plainly what was not tested.

### Server

`gofmt -l .`, `go vet ./...`, `go test ./...` in `server/`.

## Code Style Guidelines

Follow existing patterns in the target area first; below are common defaults. A component to copy: `InspectorPresenter` + `InspectorView` in `studio/src/components/timeline/navigator/inspector/`.

### Type check

`npm run typecheck` (`tsc --noEmit` over JSDoc)

- New modules start with `// @ts-check` and use JSDoc types; shared types live in `src/types/types.d.ts` (alias `@/types`).
- TypeScript 7 rules: no `baseUrl`, no Closure-style `function(...)` types.
- Never silence a type error with `@ts-ignore`; fix the cause.

### Linting

`npm run lint` (oxlint, base rules), `npm run lint:fix`

- Never suppress a rule with a disable comment; fix the cause.

### Formatting

`npx oxfmt <changed files>` (oxfmt)

- Format only the files you changed; never run it over `public/` or third-party code.
- Do not reformat unrelated code.

### CSS

`npm run lint:css` (budget ratchet: `!important`, deep selectors, raw font sizes, ui overrides, hand-made surfaces)

- Each component has its own CSS; colors, spacing and sizes come from tokens (`src/styles/tokens.css`).
- Materials come from `ui/surface` roles (`surface surface--window`, `--card`, `--well`, `--clip`, `--floating`), not from backgrounds, borders or shadows in the component (ADR 025).
- Precedence comes from cascade layers (`src/styles/index.css`), not from `!important` or long selectors.

### UI components

- Reuse `src/ui/` (icon, button, dialog, popover, tooltip, field, switch, dot, slider, tabs, progress, layout, waveform, spectrum, menu, drag). Style them through their classes and CSS custom properties. Use `data-tooltip` instead of `title` (`installTooltips` serves every one), and a popover for details or actions.
- Do not target a component's internal DOM or class names. Don't recreate Bootstrap utilities: layout goes in `src/ui/layout` or the component's CSS.

### MVP

- A view never imports stores or services; it gets state as signals from its presenter, binds them with `effect()` (`src/lib/signal.js`, ADR 012) and reports through callbacks given to its constructor. Older views still use `setState()`.
- Presenters subscribe to stores and unsubscribe in `destroy()`. Listeners are added in `onMount()` and removed in `onDestroy()`.
- DOM references start with `$` (`#$panel`); private fields use `#`; state classes are `.is-active`, `.is-disabled`, `.hide`.

### Naming and style

- `PascalCase` for classes and component files, `camelCase` for functions, variables and other modules.
- Descriptive names; no single-letter parameters (`value`, not `v`).
- Prefer destructuring and early returns.
- User-facing strings go in `src/config/constants.js`, DOM selectors in `src/config/ui.js`.
- Comment only the *why*; one concise sentence on exported functions.

## Contribution Hygiene

- Code, comments, docs and commit messages in English.
- Unsure: read more code; if still stuck, ask with short options. Never guess.
- Fix the root cause, not the symptom.
- Make focused changes; no drive-by refactors, renames or reformatting.
- Every change comes with tests; update docs when behavior or usage changes.
- Never remove, skip or comment out tests to make them pass.
- Leave no dead code, unused exports or commented-out code.
- Only the dependencies a task needs: no optional tools, linters or plugins.
- Keep docs short.
- Ask before anything hard to undo: deleting files or data, rewriting git history, changing CI or dependencies.
- Don't commit or push unless asked.
