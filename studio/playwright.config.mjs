// @ts-check
import { defineConfig } from '@playwright/test';

/**
 * Visual regression of the real app against a local baseline.
 *
 *   npm run visual:baseline   capture the reference screenshots (before a change)
 *   npm run visual:check      capture again and compare pixel by pixel
 *
 * Needs the dev servers running (Go API :8080, Vite :8081) and FFmpeg to generate
 * the test media. Baselines are local, not committed: rendering differs across
 * operating systems, so only same-machine comparisons are reliable.
 *
 * Env:
 *   CHROMIUM_PATH     browser binary, when Playwright's own revision is not installed
 *   VISUAL_URL        app url (default http://127.0.0.1:8081/)
 *   VISUAL_MAX_DIFF   max ratio of changed pixels, 0..1 (default 0)
 * One scenario only: npm run visual:check -- -g clip-selected-1440
 */
export default defineConfig({
  testDir: 'tests/visual',
  testMatch: '*.visual.mjs',
  outputDir: '.visual/results',
  snapshotPathTemplate: '.visual/baseline/{arg}{ext}',
  globalSetup: './tests/visual/global-setup.mjs',
  workers: 1,
  timeout: 120_000,
  // A missing baseline fails the check; visual:baseline overrides this
  updateSnapshots: 'none',
  reporter: [['list']],
  expect: {
    toHaveScreenshot: {
      threshold: 0.1,
      maxDiffPixelRatio: Number(process.env.VISUAL_MAX_DIFF || 0),
      animations: 'disabled',
      caret: 'hide'
    }
  },
  use: {
    baseURL: process.env.VISUAL_URL || 'http://127.0.0.1:8081/',
    browserName: 'chromium',
    launchOptions: process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {}
  }
});
