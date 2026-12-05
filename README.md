# Studio

Browser-based video/audio editor: multi-track timeline, waveforms, time-stretch, scene detection and stem separation (in the browser, on the GPU or the CPU).

Single-user, no authentication: run it locally or behind a protected network, never exposed publicly.

## Layout

```
studio/            The app (vanilla JS, Vite); there is no server
```

## Requirements

- [Node.js](https://nodejs.org/en/download) 22.12+ (24 LTS recommended)

## Run locally

```bash
cd studio && npm install && npm run dev      # :8081
```

Open <http://localhost:8081>. Everything runs in the browser; projects stay on this device.

## Tests

```bash
cd studio && npm test && npm run typecheck
```
