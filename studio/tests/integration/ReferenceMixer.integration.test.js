/**
 * The engines' render against a mixer in plain sample math (ADR 015, section 5; ADR 016): gain,
 * pan, fades and placement. It catches a clip one sample off, a wrong fade or pan law.
 *
 * The WASM mixer computes the fades from their formulas, as the reference does: within 1e-6
 * everywhere. The native engine joins sampled points with straight lines: within 1e-6 where no
 * fade is under way, 1e-3 inside fades (ADR 016, stages).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import { fadeFrames, referenceMix } from './referenceMixer';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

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
const ENGINES = {
  native: {
    engine: createEngine({
      loader: { loadFromCache: async id => LIBRARY[id] ?? null },
      native: true
    }),
    inFades: 1e-3
  },
  // Its export reads the library's conformed files, in a worker (ADR 016)
  mixer: { engine: createEngine({ loader: new BufferLoader() }), inFades: 1e-6 }
};

beforeAll(() => storeLibrary('reference-mixer', LIBRARY));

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

/** The largest difference between a render and the reference, outside fades and inside them */
const largestDifference = (rendered, [left, right], fading) => {
  const largest = { outside: 0, inside: 0 };
  [left, right].forEach((expected, channel) => {
    const data = rendered.getChannelData(channel);
    for (let index = 0; index < expected.length; index++) {
      const where = fading[index] ? 'inside' : 'outside';
      largest[where] = Math.max(largest[where], Math.abs(data[index] - expected[index]));
    }
  });
  return largest;
};

const CURVES = ['linear', 'log', 's'];

describe.each(Object.keys(ENGINES))('%s engine against the reference mixer', name => {
  const { engine, inFades } = ENGINES[name];

  /** Renders the fixture and expects it within 1e-6 of the reference, `inFades` inside fades */
  const compare = async (fixture, range) => {
    const rendered = await engine.renderOffline(mix(fixture), {
      start: range.from ?? 0,
      end: range.to
    });
    const reference = { ...range, sampleRate: RATE };
    const largest = largestDifference(
      rendered,
      referenceMix(fixture, LIBRARY, reference),
      fadeFrames(fixture, LIBRARY, reference)
    );
    expect(largest.outside).toBeLessThan(1e-6);
    expect(largest.inside).toBeLessThan(inFades);
    return largest;
  };

  it('places clips on the nearest frame, inside their file, also from half a frame', async () => {
    await compare(
      project([
        { audioId: 'sine.wav', start: 0.1, source: { start: 0.3, end: 1.2 } },
        { audioId: 'noise.wav', start: 0.5, source: { start: 0.25, end: 1 } },
        { audioId: 'clicks.wav', start: 0.25 + 0.5 / RATE, source: { start: 0.1, end: 1.6 } }
      ]),
      { to: 2 }
    );
  });

  it('applies gain and equal-power pan, on one channel and on two', async () => {
    const pans = [-1, -0.8, -0.3, 0, 0.25, 0.7, 1];
    const fixture = project(
      pans.flatMap((pan, index) => [
        {
          audioId: 'sine.wav',
          start: index * 0.2,
          source: { start: 0, end: 0.2 },
          pan,
          gain: 0.7
        },
        { audioId: 'noise.wav', start: index * 0.2, source: { start: 0, end: 0.2 }, pan }
      ])
    );

    await compare(fixture, { to: 1.5 });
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

    await compare(fixture, { to: 2.2 });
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

      await compare(fixture, { from: 0.65, to: 2.2 });
      await compare(fixture, { from: 1.75, to: 2.2 });
    });
  }

  it('leaves a muted clip out', async () => {
    const fixture = project([
      { audioId: 'noise.wav', start: 0, source: { start: 0, end: 1 }, muted: true }
    ]);

    expect(await compare(fixture, { to: 1 })).toEqual({ outside: 0, inside: 0 });
  });
});
