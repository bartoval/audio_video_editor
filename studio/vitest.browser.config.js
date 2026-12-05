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
      instances: [
        {
          browser: 'chromium',
          // A fake audio output, as on CI: the tests' timing never waits on this machine's
          // speakers (a Bluetooth output that drops stalls the AudioContext for seconds)
          provider: playwright({
            launchOptions: {
              args: ['--disable-audio-output'],
              ...(executablePath ? { executablePath } : {})
            }
          })
        },
        // The module's goldens must be the same bytes in Firefox; what it decodes for the import,
        // the import itself, the reader's rings (ADR 016), a compared clip's two voices, a clip's
        // automation, the buses and the export
        {
          browser: 'firefox',
          // CI gives Firefox a sound server of its own: without one its AudioContext never runs
          provider: playwright({
            launchOptions: process.env.FIREFOX_PULSE_SERVER
              ? { env: { ...process.env, PULSE_SERVER: process.env.FIREFOX_PULSE_SERVER } }
              : {}
          }),
          include: [
            'tests/integration/ModuleGoldens.integration.test.js',
            'tests/integration/Compare.integration.test.js',
            'tests/integration/Automation.integration.test.js',
            'tests/integration/Buses.integration.test.js',
            'tests/integration/ExportAudio.integration.test.js',
            'tests/integration/ImportDecode.integration.test.js',
            'tests/integration/MediaImport.integration.test.js',
            'tests/integration/Rings.integration.test.js'
          ]
        }
      ]
    },
    include: ['tests/integration/**/*.test.js'],
    setupFiles: ['./tests/integration/setup.js'],
    testTimeout: 10000,
    globals: true
  }
});
