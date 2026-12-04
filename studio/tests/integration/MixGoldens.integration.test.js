/**
 * Golden renders of the export (ADR 015, section 5): each clip of the fixture projects, rendered
 * alone by the export, is kept as a snapshot of its samples (a SHA-256, with peak and RMS to read
 * a difference). While the audio engine is rebuilt they must stay bit-identical.
 *
 * Clips are rendered one at a time because the browser sums three or more clips in an order
 * that changes between renders (1 ulp apart); the whole mix is checked against the sum of its
 * clips within 1e-6 instead.
 *
 * Record again only after listening to the change: `npm run test:integration -- -u`. They
 * belong to the browser that rendered them (its biquads and resampler).
 */
import { describe, it, expect } from 'vitest';
import { mix } from '../../src/project/mix';
import { createEngine } from '../../src/lib/audio/engine';
import { FIXTURES, LIBRARY } from './goldenFixtures';

/** The export's engine, reading the fixtures' library: nothing stored, nothing rendered */
const engine = createEngine({ loader: { loadFromCache: async id => LIBRARY[id] ?? null } });

/** What the snapshot keeps of a mix */
const digest = async mix => {
  const channels = Array.from({ length: mix.numberOfChannels }, (_, index) =>
    mix.getChannelData(index)
  );
  const samples = new Float32Array(mix.length * channels.length);
  channels.forEach((data, index) => samples.set(data, index * mix.length));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', samples));
  const peak = samples.reduce((max, value) => Math.max(max, Math.abs(value)), 0);
  const rms = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);

  return {
    sha256: Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join(''),
    length: mix.length,
    channels: mix.numberOfChannels,
    peak: Number(peak.toFixed(6)),
    rms: Number(rms.toFixed(6))
  };
};

/** The export's render of a project, 2.5 s long */
const render = project => engine.renderOffline(mix(project), { end: 2.5 });

/** The largest difference between a mix and the sum of other renders */
const differenceFromSum = (whole, parts) => {
  let largest = 0;
  for (let channel = 0; channel < whole.numberOfChannels; channel++) {
    const data = whole.getChannelData(channel);
    for (let index = 0; index < data.length; index++) {
      const sum = parts.reduce((total, part) => total + part.getChannelData(channel)[index], 0);
      largest = Math.max(largest, Math.abs(data[index] - sum));
    }
  }
  return largest;
};

describe('Mix goldens', () => {
  for (const [name, fixture] of Object.entries(FIXTURES)) {
    it(`renders each clip of "${name}" as recorded, and the mix as their sum`, async () => {
      const parts = [];
      const digests = {};
      for (const [id, clip] of Object.entries(fixture.clips)) {
        const part = await render({ ...fixture, clips: { [id]: clip } });
        parts.push(part);
        digests[id] = await digest(part);
      }

      expect(digests).toMatchSnapshot();
      expect(differenceFromSum(await render(fixture), parts)).toBeLessThan(1e-6);
    });
  }
});
