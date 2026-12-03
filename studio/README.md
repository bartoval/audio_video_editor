# Studio Frontend

Web-based DAW (Digital Audio Workstation) built with vanilla JavaScript, Vite, and MVP pattern.

## Stack

- **Vite** - Build tool / dev server
- **Vanilla JS** (ES modules) - No framework
- **`src/ui/`** - own UI components and layouts, no CSS framework
- **Web Audio API** - Audio processing
- **IndexedDB** - Offline persistence

## Quick Start

```bash
npm install
npm run dev    # http://localhost:8081
```

## Development

```bash
npm run dev              # Hot reload dev server
npm test                 # Unit tests (vitest)
npm run test:coverage    # Coverage report
npm run test:integration # Browser integration tests
npm run typecheck        # Type checking (@ts-check + JSDoc)
npm run lint             # oxlint
npm run lint:fix         # oxlint auto-fix
npm run format           # oxfmt
```

There are no git hooks: CI checks lint, formatting, the CSS budget, types and tests.

## Project Structure

```text
src/
├── components/        # UI components (MVP pattern)
│   └── timeline/      # Timeline editor, tracks, navigator, Inspector
├── config/            # Constants, routes, UI selectors
├── lib/               # Core libraries (MasterClock, audio engine, export, video, stems, signals)
├── project/           # The project: model, commands, undo (ADR 008)
├── services/          # Application services (PlaybackController, local storage, etc.)
├── store/             # Session stores: playbackStore, uiStore
├── ui/                # Own UI components (icon, button, dialog, popover, waveform, ...)
└── types/             # TypeScript definitions (@ts-check + JSDoc)
```

## Key Patterns

- **Project store** — the project changes only through typed, undoable commands (ADR 008)
- **MVP** — presenters read stores and send commands; views get state as signals and report
  through callbacks (ADR 012); older views still use `setState()`
- **Session stores** — `createStore()` for `playbackStore` and `uiStore`
- **EventService** — local bus for one-shot signals between components
