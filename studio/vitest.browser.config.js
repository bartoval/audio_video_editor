import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// CHROMIUM_PATH: optional, for environments where Playwright's own browser is not installed
const executablePath = process.env.CHROMIUM_PATH;

export default defineConfig({
  // Cross-origin isolated, as the app: the WASM mixer needs SharedArrayBuffer (ADR 016)
  server: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp'
    }
  },
  test: {
    browser: {
      enabled: true,
      headless: true,
      provider: playwright({ launchOptions: executablePath ? { executablePath } : {} }),
      instances: [{ browser: 'chromium' }]
    },
    include: ['tests/integration/**/*.test.js'],
    setupFiles: ['./tests/integration/setup.js'],
    testTimeout: 10000,
    globals: true
  }
});
