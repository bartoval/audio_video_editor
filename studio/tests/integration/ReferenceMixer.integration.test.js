/**
 * The engine's render against a mixer in plain sample math (ADR 015, section 5): gain, pan,
 * fades and placement within 1e-6. It catches a clip one sample off, a wrong fade or pan law.
 */
import { describe, it, expect } from 'vitest';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import { referenceMix } from './referenceMixer';

const RATE = PROJECT_RATE;

/** Same numbers on every run: a linear congruential generator */
const seeded = seed => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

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

const noise = seeded(11);
const LIBRARY = {
  'sine.wav': makeAudio(1, 2, (_, index) => 0.5 * Math.sin((2 * Math.PI * 440 * index) / RATE)),
  'noise.wav': makeAudio(2, 2, () => noise() * 0.6 - 0.3),
  'clicks.wav': makeAudio(2, 2, (channel, index) =>
    index % (RATE / 4) === 0 ? (channel ? -0.9 : 0.9) : 0
  )
};
const engine = createEngine({ loader: { loadFromCache: async id => LIBRARY[id] ?? null } });

const project = clips => ({
  version: PROJECT_VERSION,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(
    clips.map((clip, index) => [`c${index}`, createClip({ id: `c${index}`, rowId: 'r', ...clip })])
  ),
  markers: []
});

/** The largest difference between the engine's render and the reference, per channel */
const largestDifference = (rendered, [left, right]) => {
  let largest = 0;
  [left, right].forEach((expected, channel) => {
    const data = rendered.getChannelData(channel);
    for (let index = 0; index < expected.length; index++) {
      largest = Math.max(largest, Math.abs(data[index] - expected[index]));
    }
  });
  return largest;
};

const compare = async (fixture, range) => {
  const rendered = await engine.renderOffline(mix(fixture), {
    start: range.from ?? 0,
    end: range.to
  });
  return largestDifference(
    rendered,
    referenceMix(fixture, LIBRARY, { ...range, sampleRate: RATE })
  );
};

const CURVES = ['linear', 'log', 's'];

describe('engine against the reference mixer', () => {
  it('places clips at their start, inside their file, between two samples too', async () => {
    const fixture = project([
      { audioId: 'sine.wav', start: 0.1, source: { start: 0.3, end: 1.2 } },
      { audioId: 'noise.wav', start: 0.5, source: { start: 0.25, end: 1 } },
      { audioId: 'clicks.wav', start: 0.25 + 0.5 / RATE, source: { start: 0.1, end: 1.6 } }
    ]);

    expect(await compare(fixture, { to: 2 })).toBeLessThan(1e-6);
  });

  it('applies gain and equal-power pan, on one channel and on two', async () => {
    const pans = [-1, -0.8, -0.3, 0, 0.25, 0.7, 1];
    // Starts exact in binary: a start a rounding error past a sample is a matter of its own
    const fixture = project(
      pans.flatMap((pan, index) => [
        {
          audioId: 'sine.wav',
          start: index * 0.25,
          source: { start: 0, end: 0.2 },
          pan,
          gain: 0.7
        },
        { audioId: 'noise.wav', start: index * 0.25, source: { start: 0, end: 0.2 }, pan }
      ])
    );

    expect(await compare(fixture, { to: 1.8 })).toBeLessThan(1e-6);
  });

  it('fades in and out with every curve', async () => {
    const fixture = project(
      CURVES.map((curve, index) => ({
        audioId: 'noise.wav',
        start: index * 0.7,
        source: { start: 0, end: 0.6 },
        fadeIn: 0.2,
        fadeOut: 0.25,
        fadeInCurve: curve,
        fadeOutCurve: curve
      }))
    );

    expect(await compare(fixture, { to: 2.2 })).toBeLessThan(1e-6);
  });

  for (const curve of CURVES) {
    // Playing from a time starts the clips there, as playback does after a seek
    it(`plays from inside a fade-in and inside a fade-out, ${curve}`, async () => {
      const fixture = project([
        {
          audioId: 'noise.wav',
          start: 0.5,
          source: { start: 0, end: 1.5 },
          fadeIn: 0.4,
          fadeOut: 0.5,
          fadeInCurve: curve,
          fadeOutCurve: curve
        }
      ]);

      expect(await compare(fixture, { from: 0.65, to: 2.2 })).toBeLessThan(1e-6);
      expect(await compare(fixture, { from: 1.75, to: 2.2 })).toBeLessThan(1e-6);
    });
  }

  it('leaves a muted clip out', async () => {
    const fixture = project([
      { audioId: 'noise.wav', start: 0, source: { start: 0, end: 1 }, muted: true }
    ]);

    expect(await compare(fixture, { to: 1 })).toBe(0);
  });
});
