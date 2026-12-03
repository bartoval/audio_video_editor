/**
 * Golden renders of the export (ADR 015, section 5): fixture projects mixed by the export are
 * kept as snapshots of their samples (a SHA-256, with peak and RMS to read a difference). While
 * the audio engine is rebuilt the export must stay bit-identical to them.
 *
 * Record again only after listening to the change: `npm run test:integration -- -u`. They
 * belong to the browser that rendered them (its biquads and resampler).
 */
import { describe, it, expect } from 'vitest';
import { renderMix } from '../../src/lib/export/renderMix';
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
  version: 2,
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


const firstDiff = (a, b) => {
  for (let c = 0; c < 2; c++) {
    const x = a.getChannelData(c), y = b.getChannelData(c);
    for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) return { c, i, t: i / RATE, x: x[i], y: y[i] };
  }
  return null;
};
describe('probe', () => {
  it('compares', async () => {
    window.audioContextInstance ??= new AudioContext({ sampleRate: RATE });
    const loader = { loadFromCache: async id => LIBRARY[id] ?? null };
    const out = [];
    const ref = await renderMix(FIXTURES.placement, 2.5, loader);
    for (let k = 0; k < 4; k++) {
      const old = await renderMix(FIXTURES.placement, 2.5, loader);
      const neu = await engine.renderOffline(mix(FIXTURES.placement), { end: 2.5 });
      out.push({ oldVsRef: firstDiff(old, ref), newVsRef: firstDiff(neu, ref), old: (await digest(old)).sha256.slice(0,8), neu: (await digest(neu)).sha256.slice(0,8) });
    }
    expect(JSON.stringify(out)).toBe("");
  });
});
