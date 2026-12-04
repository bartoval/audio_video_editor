/**
 * What the app asks of the engine besides the timeline's playback (ADR 015's interface, played by
 * the WASM mixer of ADR 016):
 * - the audition of one clip (the Inspector's preview): the clip alone, from a time in it, with
 *   its gain and pan but without its fades, then its end reported;
 * - a playing clip's spectrum (drawn behind the EQ): the mixer reads it from its tap ring;
 * - clips stretched or pitched: rendered by the worker, stored, then played through rings as the
 *   export renders them;
 * - loudness (ADR 024): the master's meter and a clip's, live, and measured offline.
 */
import { beforeAll, describe, it, expect, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { createEq } from '../../src/project/eq';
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
 * The library as the import leaves it on this device (conformed files), read through the mixer's
 * rings; renders of stretched or pitched clips are stored there too
 */
const engine = createEngine({ loader: new BufferLoader() });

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

// A click: the browser lets the audio context run only after a gesture
beforeAll(async () => {
  await userEvent.click(document.body);
  await storeLibrary('engine-features', LIBRARY);
});

describe('the engine', () => {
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

    expect(levels[1]).toBeGreaterThan(levels[0] + 30);
    expect(levels[1]).toBeGreaterThan(levels[2] + 30);
  });
});

describe('the mixer engine', () => {
  it.each([
    ['stretched', { stretch: 1.25 }],
    ['pitched', { pitch: 3 }]
  ])(
    'plays a %s clip from its stored render, through rings, as its export renders it',
    async (_, change) => {
      const fixture = project([
        { audioId: 'noise.wav', start: 0, source: { start: 0.5, end: 2 }, gain: 0.7, ...change }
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
    }
  );

  it('says its capture fell behind, rather than give back frames written over', async () => {
    // An engine of its own: the one shared here would keep polling on a timer that never fires
    const busy = createEngine({ loader: new BufferLoader() });
    busy.setMix(mix(project([{ audioId: 'tone.wav', start: 0, source: { start: 0, end: 3 } }])));
    await ready(busy, ['c0']);
    // The capture's reads never come, as on a page busy elsewhere, while the mixer plays a second
    vi.useFakeTimers({ toFake: ['setInterval'] });
    try {
      const capture = busy.tap('master', 'capture');
      await capture.start();
      busy.play(0);
      await wait(1000);
      busy.pause(0);
      await expect(capture.stop()).rejects.toThrow('The capture fell behind the mixer');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('loudness', () => {
  // A tone, then noise through an EQ, both over more than 3 s before the range ends: every window
  // of the meters closes on silence, live as offline
  const fixture = () =>
    project([
      { audioId: 'tone.wav', start: 0, source: { start: 0, end: 2 }, gain: 0.5, pan: -0.4 },
      {
        audioId: 'noise.wav',
        start: 0.5,
        source: { start: 0, end: 2 },
        eq: {
          ...createEq(),
          bands: [
            { type: 'highpass', frequency: 200, gain: 0, q: 0.71, on: true, slope: 12 },
            { type: 'peaking', frequency: 2000, gain: 6, q: 1, on: true }
          ]
        }
      }
    ]);
  const END = 5.6;
  /** What both reads must agree on: what the range adds up to, not its last moment */
  const values = ({ integrated, momentaryMax, shortTermMax, range, truePeak, samplePeak }) => ({
    integrated,
    momentaryMax,
    shortTermMax,
    range,
    truePeak,
    samplePeak
  });

  it('reads, after playing a range, what measuring it offline gives: the master and a clip', async () => {
    const played = mix(fixture());
    engine.setMix(played);
    await ready(engine, ['c0', 'c1']);
    const master = engine.tap('master', 'loudness');
    const clip = engine.tap('c1', 'loudness');
    expect(clip.read()).toBeNull(); // the clip is tapped from now on
    // Counted since the mixer started: earlier tests may have starved it
    const starved = engine.ringStatus()?.starvedFrames ?? 0;

    engine.play(0);
    for (let reading = master.read(); !reading || reading.seconds < END + 0.1;) {
      await wait(100);
      reading = master.read();
    }
    engine.pause(0);
    const live = { master: master.read(), clip: clip.read() };
    const offline = {
      master: await engine.measure(played, { end: END }),
      clip: await engine.measure(played, { end: END, target: 'c1' })
    };

    expect(engine.ringStatus().starvedFrames).toBe(starved);
    expect(values(live.master)).toEqual(values(offline.master));
    expect(values(live.clip)).toEqual(values(offline.clip));
    // The noise through its EQ, louder than the tone alone at half its level
    expect(offline.master.integrated).toBeGreaterThan(offline.clip.integrated);
    expect(offline.clip.range).not.toBeNull();
    expect(offline.master.truePeak).toBeGreaterThanOrEqual(offline.master.samplePeak);
  });

  it('measures from start to end exactly: a clip 10 frames past the end is not heard', async () => {
    const [start, end] = [0.25 + 33 / RATE, 1 + 77 / RATE]; // both inside a block
    const quiet = { audioId: 'tone.wav', start: 0, source: { start: 0, end: 2 }, gain: 0.2 };
    const late = { audioId: 'noise.wav', start: end + 10 / RATE, source: { start: 0, end: 1 } };
    const alone = await engine.measure(mix(project([quiet])), { start, end });
    const followed = await engine.measure(mix(project([quiet, late])), { start, end });

    expect(alone.seconds).toBe((Math.round(end * RATE) - Math.round(start * RATE)) / RATE);
    expect(followed).toEqual(alone);
    expect(alone.samplePeak).toBeCloseTo(20 * Math.log10(0.1), 3);
  });

  it("starts a meter again when asked: the master's, then the tapped clip's", async () => {
    engine.setMix(mix(fixture()));
    await ready(engine, ['c0', 'c1']);
    const master = engine.tap('master', 'loudness');
    const clip = engine.tap('c1', 'loudness');
    clip.read();
    engine.play(0);
    await wait(1500);
    const before = { master: master.read(), clip: clip.read() };
    master.reset();
    await wait(200);
    const after = master.read();
    clip.reset();
    await wait(200);
    const clipAfter = clip.read();
    engine.pause(0);

    expect(before.master.seconds).toBeGreaterThan(1);
    expect(before.clip.seconds).toBeGreaterThan(1);
    expect(after.seconds).toBeLessThan(0.5);
    expect(clipAfter.seconds).toBeLessThan(0.5);
  });
});
