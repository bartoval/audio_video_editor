// @ts-check
import { defineConfig } from '@playwright/test';

/**
 * Smoke tests of the built app, served by `vite preview`: what only the build can break (how
 * workers and worklets are bundled). `npm run test:smoke` builds first.
 *
 * Env: CHROMIUM_PATH, a browser binary, when Playwright's own revision is not installed.
 */
const PORT = 4174;

export default defineConfig({
  testDir: 'tests/smoke',
  testMatch: '*.smoke.mjs',
  outputDir: '.smoke/results',
  workers: 1,
  timeout: 60_000,
  reporter: [['list']],
  webServer: {
    command: `npx vite preview --port ${PORT} --strictPort`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    timeout: 30_000
  },
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    browserName: 'chromium',
    launchOptions: {
      // A fake audio output, as the integration tests: never this machine's speakers
      args: ['--autoplay-policy=no-user-gesture-required', '--disable-audio-output'],
      ...(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
    }
  }
});
