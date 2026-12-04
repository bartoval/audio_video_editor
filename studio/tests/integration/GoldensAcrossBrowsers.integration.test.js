/**
 * The goldens in other browsers (ADR 015): Chromium writes each fixture clip's render to
 * .visual/goldens-chromium/; Firefox and WebKit render the same clips and report the largest
 * difference from Chromium's, per clip, in .visual/measures/goldens-<browser>.json.
 *
 * Manual, with VITE_GOLDENS_ACROSS=1: first with the browser suite's config (Chromium), then with
 * a copy of it whose `browser.instances` are Firefox and WebKit (`--browser` only filters the
 * instances a config has). WebKit needs Ubuntu's libicu74 and libjpeg-turbo8.
 */
import { describe, it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { mix } from '../../src/project/mix';
import { createEngine } from '../../src/lib/audio/engine';
import { FIXTURES, LIBRARY } from './goldenFixtures';

const engine = createEngine({
  loader: { loadFromCache: async id => LIBRARY[id] ?? null },
  native: true
});

const browser = /Firefox/.test(navigator.userAgent)
  ? 'firefox'
  : /Chrome/.test(navigator.userAgent)
    ? 'chromium'
    : 'webkit';

const toBase64 = channels => {
  const bytes = new Uint8Array(channels.reduce((sum, data) => sum + data.byteLength, 0));
  let at = 0;
  channels.forEach(data => {
    bytes.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), at);
    at += data.byteLength;
  });
  let text = '';
  for (let i = 0; i < bytes.length; i += 8192) {
    text += String.fromCharCode(...bytes.subarray(i, i + 8192));
  }
  return btoa(text);
};

const fromBase64 = text => {
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Float32Array(bytes.buffer);
};

describe.runIf(import.meta.env.VITE_GOLDENS_ACROSS)('goldens across browsers', () => {
  it(`renders each golden clip in ${browser}`, { timeout: 120000 }, async () => {
    const report = {};

    for (const [name, fixture] of Object.entries(FIXTURES)) {
      for (const [id, clip] of Object.entries(fixture.clips)) {
        const rendered = await engine.renderOffline(mix({ ...fixture, clips: { [id]: clip } }), {
          end: 2.5
        });
        const channels = [rendered.getChannelData(0), rendered.getChannelData(1)];
        const path = `.visual/goldens-chromium/${name}-${id}.b64`;

        if (browser === 'chromium') {
          await commands.writeFile(path, toBase64(channels));
          continue;
        }

        const reference = fromBase64(await commands.readFile(path));
        // The largest difference, and where: a start, an edge or all along tell different causes
        let largest = { difference: 0, seconds: 0 };
        channels.forEach((data, channel) => {
          for (let i = 0; i < data.length; i++) {
            const difference = Math.abs(data[i] - reference[channel * data.length + i]);
            if (difference > largest.difference)
              largest = { difference, seconds: (i / data.length) * 2.5 };
          }
        });
        report[`${name}/${id}`] = largest;
      }
    }

    if (browser !== 'chromium') {
      await commands.writeFile(
        `.visual/measures/goldens-${browser}.json`,
        JSON.stringify(report, null, 2)
      );
    }
    expect(Object.keys(FIXTURES).length).toBeGreaterThan(0);
  });
});
