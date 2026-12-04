import { defineConfig } from 'vitest/config';
import { playwright } from '@vitest/browser-playwright';

// Temporary: a visible Chrome with its real audio output, for the A/V sync measure
export default defineConfig({
  test: {
    browser: {
      enabled: true,
      headless: false,
      provider: playwright({
        launchOptions: {
          executablePath: '/usr/bin/google-chrome',
          ignoreDefaultArgs: ['--mute-audio'],
          args: ['--autoplay-policy=no-user-gesture-required']
        }
      }),
      instances: [{ browser: 'chromium' }]
    },
    include: ['tests/integration/**/*.test.js'],
    globals: true
  }
});
