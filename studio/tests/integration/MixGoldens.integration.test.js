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
import { createClip } from '../../src/project';
import { createEq } from '../../src/project/eq';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';

const RATE = PROJECT_RATE;

/** Same numbers on every run: a linear congruential generator */
const seeded = seed => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/**
 * A library file made in the test, already decoded at the mix rate
 * @param {number} channels
 * @param {number} seconds
 * @param {(channel: number, index: number) => number} sample
 */
const makeAudio = (channels, seconds, sample) => {
  const buffer = new AudioBuffer({
    length: Math.round(seconds * RATE),
    numberOfChannels: channels,
    sampleRate: RATE
  });
  for (let channel = 0; channel < channels; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < data.length; index++) data[index] = sample(channel, index);
  }
  return buffer;
};

const noise = seeded(7);
const LIBRARY = {
  'sine.wav': makeAudio(1, 2, (_, index) => 0.5 * Math.sin((2 * Math.PI * 440 * index) / RATE)),
  'noise.wav': makeAudio(2, 2, () => noise() * 0.6 - 0.3),
  // A one-sample click every 0.25 s: placement errors show as moved clicks
  'clicks.wav': makeAudio(2, 2, (channel, index) =>
    index % (RATE / 4) === 0 ? (channel ? -0.9 : 0.9) : 0
  )
};

/** The export's engine, reading the library above: nothing stored, nothing rendered */
const engine = createEngine({ loader: { loadFromCache: async id => LIBRARY[id] ?? null } });

const project = clips => ({
  version: 3,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(
    clips.map((clip, index) => [`c${index}`, createClip({ id: `c${index}`, rowId: 'r', ...clip })])
  ),
  markers: []
});

const eq = {
  ...createEq(),
  bands: [
    { type: 'highpass', frequency: 120, gain: 0, q: 0.71, on: true, slope: 24 },
    { type: 'peaking', frequency: 1000, gain: 6, q: 2, on: true },
    { type: 'notch', frequency: 3000, gain: 0, q: 4, on: true },
    { type: 'highshelf', frequency: 8000, gain: -9, q: 0.71, on: true }
  ]
};

const FIXTURES = {
  placement: project([
    { audioId: 'sine.wav', start: 0, source: { start: 0, end: 1 } },
    { audioId: 'noise.wav', start: 0.5, source: { start: 0.3, end: 1.1 } },
    // Between two samples
    { audioId: 'clicks.wav', start: 0.25 + 0.5 / RATE, source: { start: 0.1, end: 1.6 } },
    { audioId: 'noise.wav', start: 1, source: { start: 0, end: 1 }, muted: true }
  ]),
  'gain and pan': project([
    { audioId: 'sine.wav', start: 0, source: { start: 0, end: 0.5 }, gain: 0.5, pan: 0.25 },
    { audioId: 'sine.wav', start: 0.5, source: { start: 0, end: 0.5 }, gain: 1.5, pan: -0.8 },
    { audioId: 'noise.wav', start: 1, source: { start: 0, end: 0.5 }, pan: 0.25 },
    { audioId: 'noise.wav', start: 1.5, source: { start: 0, end: 0.5 }, gain: 0.7, pan: -0.8 },
    { audioId: 'clicks.wav', start: 0, source: { start: 0, end: 2 }, pan: 1 }
  ]),
  fades: project(
    ['linear', 'log', 's'].map((curve, index) => ({
      audioId: 'noise.wav',
      start: index * 0.7,
      source: { start: 0, end: 1 },
      fadeIn: 0.2,
      fadeOut: 0.35,
      fadeInCurve: curve,
      fadeOutCurve: curve
    }))
  ),
  eq: project([
    { audioId: 'noise.wav', start: 0, source: { start: 0, end: 1.5 }, eq },
    { audioId: 'clicks.wav', start: 0.1, source: { start: 0, end: 1.5 }, eq, pan: 0.25 }
  ])
};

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
