/**
 * What the app asks of the engine besides the timeline's playback, through both engines (ADR 015's
 * interface; the WASM mixer of ADR 016 behind its developer switch):
 * - the audition of one clip (the Inspector's preview): the clip alone, from a time in it, with
 *   its gain and pan but without its fades, then its end reported;
 * - a playing clip's spectrum (drawn behind the EQ): the mixer reads it from its tap ring;
 * - clips stretched or pitched: rendered by the worker, then mixed as any other clip.
 */
import { beforeAll, describe, it, expect, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/** Same numbers on every run: a linear congruential generator */
const seeded = seed => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

const makeAudio = (seconds, sample) => {
  const buffer = new AudioBuffer({ length: seconds * RATE, numberOfChannels: 2, sampleRate: RATE });
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel);
    for (let index = 0; index < data.length; index++) data[index] = sample(channel, index);
  }
  return buffer;
};

const noise = seeded(5);
const LIBRARY = {
  'tone.wav': makeAudio(3, (_, index) => 0.5 * Math.sin((2 * Math.PI * 1000 * index) / RATE)),
  'noise.wav': makeAudio(3, () => noise() * 0.6 - 0.3)
};
/**
 * The library as the import leaves it on this device (conformed files): the native engine loads
 * them, the mixer's reader reads them through its rings; renders of stretched or pitched clips
 * are stored there too, so both engines mix the same render
 */
const loader = new BufferLoader();
const ENGINES = {
  native: createEngine({ loader, native: true }),
  mixer: createEngine({ loader })
};

const project = clips => ({
  version: PROJECT_VERSION,
  edgeFades: false,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(
    clips.map((clip, index) => [`c${index}`, createClip({ id: `c${index}`, rowId: 'r', ...clip })])
  ),
  markers: []
});

/** Resolves when every clip of the mix has its audio */
const ready = (engine, ids) =>
  new Promise(resolve => {
    const check = status => {
      if (!ids.every(id => status.clips[id]?.state === 'ready')) return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = engine.status.subscribe(check);
    check(engine.status.get());
  });

/** A clip's spectrum after `reads` readings 50 ms apart, as the EQ's drawing reads it */
const spectrum = async (engine, clipId, frequencies, reads = 20) => {
  const tap = engine.tap(clipId, 'spectrum');
  let levels = null;
  for (let read = 0; read < reads; read++) {
    levels = tap.read(frequencies);
    await wait(50);
  }
  return levels;
};

const tones = {};

// A click: the browser lets the audio context run only after a gesture
beforeAll(async () => {
  await userEvent.click(document.body);
  await storeLibrary('engine-features', LIBRARY);
});

describe.each(Object.keys(ENGINES))('%s engine', name => {
  const engine = ENGINES[name];

  it('auditions one clip alone, from a time in it, without its fades, and reports its end', async () => {
    const fixture = project([
      {
        audioId: 'noise.wav',
        start: 1,
        source: { start: 0, end: 3 },
        gain: 0.5,
        pan: 0.3,
        fadeIn: 1,
        fadeOut: 1
      },
      { audioId: 'tone.wav', start: 1, source: { start: 0, end: 3 } }
    ]);
    engine.setMix(mix(fixture));
    await ready(engine, ['c0', 'c1']);

    const capture = engine.tap('master', 'capture');
    await capture.start();
    let ended = false;
    const from = 2.4;
    const handle = await engine.audition('c0', { from, onEnded: () => (ended = true) });
    await wait(900);
    const recording = await capture.stop();

    expect(handle.from).toBe(from);
    expect(ended).toBe(true);

    // What was heard, from its first sound: the noise alone at its gain and pan, no fade
    const [left, right] = [0, 1].map(channel =>
      recording.blocks.flatMap(block => [...(block.channels[channel] ?? [])])
    );
    const first = left.findIndex(value => value !== 0);
    const length = Math.round((3 - from) * RATE);
    const x = 0.3 * (Math.PI / 2);
    const source = [0, 1].map(channel => LIBRARY['noise.wav'].getChannelData(channel));
    let largest = 0;
    for (let n = 0; n < length; n++) {
      const [l, r] = source.map(data => data[Math.round(from * RATE) + n] * 0.5);
      largest = Math.max(
        largest,
        Math.abs(left[first + n] - l * Math.cos(x)),
        Math.abs(right[first + n] - (r + l * Math.sin(x)))
      );
    }
    expect(largest).toBeLessThan(1e-6);
    expect(left.slice(first + length).every(value => value === 0)).toBe(true);
  });

  it("reads a playing clip's spectrum: its tone stands out", async () => {
    engine.setMix(mix(project([{ audioId: 'tone.wav', start: 0, source: { start: 0, end: 3 } }])));
    await ready(engine, ['c0']);
    engine.play(0);
    const levels = await spectrum(engine, 'c0', [250, 1000, 4000]);
    engine.pause(0);

    tones[name] = levels[1];
    expect(levels[1]).toBeGreaterThan(levels[0] + 30);
    expect(levels[1]).toBeGreaterThan(levels[2] + 30);
    // The mixer's FFT reads as the native analyser does
    if (tones.native !== undefined && tones.mixer !== undefined) {
      expect(Math.abs(tones.mixer - tones.native)).toBeLessThan(2);
    }
  });

  it.each([
    ['stretched', { stretch: 1.25 }],
    ['pitched', { pitch: 3 }]
  ])('mixes a %s clip as the native engine does', async (_, change) => {
    const fixture = project([
      { audioId: 'noise.wav', start: 0.1, source: { start: 0.5, end: 2 }, gain: 0.7, ...change }
    ]);
    // The native render first: it stores the stretched audio, which the mixer then reads
    const native = await ENGINES.native.renderOffline(mix(fixture), { end: 2.5 });
    const rendered = await engine.renderOffline(mix(fixture), { end: 2.5 });

    let largest = 0;
    let loudest = 0;
    for (let channel = 0; channel < 2; channel++) {
      const [a, b] = [rendered.getChannelData(channel), native.getChannelData(channel)];
      for (let index = 0; index < a.length; index++) {
        largest = Math.max(largest, Math.abs(a[index] - b[index]));
        loudest = Math.max(loudest, Math.abs(a[index]));
      }
    }
    expect(loudest).toBeGreaterThan(0.1);
    expect(largest).toBeLessThan(1e-6);
  });
});

describe('the mixer engine', () => {
  it('plays a stretched clip from its stored render, through rings, as its export renders it', async () => {
    const engine = ENGINES.mixer;
    const fixture = project([
      { audioId: 'noise.wav', start: 0, source: { start: 0.5, end: 2 }, gain: 0.7, stretch: 1.25 }
    ]);
    const rendered = await engine.renderOffline(mix(fixture), { end: 1.5 });
    engine.setMix(mix(fixture));
    await ready(engine, ['c0']);

    const capture = engine.tap('master', 'capture');
    await capture.start();
    engine.play(0);
    await wait(700);
    engine.pause(0);
    const recording = await capture.stop();

    // Each block that played, against the render at its timeline frame: the same bits
    const played = recording.blocks.filter(block => block.timeline !== null);
    const expected = [rendered.getChannelData(0), rendered.getChannelData(1)];
    let compared = 0;
    for (const block of played.slice(0, -4)) {
      for (let channel = 0; channel < 2; channel++) {
        expect(block.channels[channel]).toEqual(
          expected[channel].subarray(block.timeline, block.timeline + 128)
        );
      }
      compared++;
    }
    expect(compared).toBeGreaterThan(100);
    expect(engine.ringStatus().starvedFrames).toBe(0);
  });

  it('says its capture fell behind, rather than give back frames written over', async () => {
    const engine = ENGINES.mixer;
    engine.setMix(mix(project([{ audioId: 'tone.wav', start: 0, source: { start: 0, end: 3 } }])));
    await ready(engine, ['c0']);
    // The capture's reads never come, as on a page busy elsewhere, while the mixer plays a second
    vi.useFakeTimers({ toFake: ['setInterval'] });
    try {
      const capture = engine.tap('master', 'capture');
      await capture.start();
      engine.play(0);
      await wait(1000);
      engine.pause(0);
      await expect(capture.stop()).rejects.toThrow('The capture fell behind the mixer');
    } finally {
      vi.useRealTimers();
    }
  });
});
