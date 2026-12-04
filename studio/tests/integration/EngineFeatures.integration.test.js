/**
 * What the app asks of the engine besides the timeline's playback (ADR 015's interface, played by
 * the WASM mixer of ADR 016):
 * - the audition of one clip (the Inspector's preview): the clip alone, from a time in it, with
 *   its gain and pan but without its fades, then its end reported;
 * - a playing clip's spectrum (drawn behind the EQ): the mixer reads it from its tap ring;
 * - clips stretched or pitched: rendered by the worker, stored, then played through rings as the
 *   export renders them;
 * - loudness (ADR 024): the master's meter and a clip's, live, and measured offline;
 * - dynamics (ADR 024): gate, compressor and de-esser played as the export renders them, their
 *   reductions read, and switched while playing without a click.
 */
import { beforeAll, describe, it, expect, vi } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { createEq } from '../../src/project/eq';
import { createCompressor, createDeesser, createGate } from '../../src/project/dynamics';
import { PROJECT_VERSION } from '../../src/project/model';
import { clipMix, mix } from '../../src/project/mix';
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

describe('dynamics', () => {
  const EQ = {
    ...createEq(),
    bands: [{ type: 'peaking', frequency: 1000, gain: 3, q: 1, on: true }]
  };
  const SLOTS = {
    gate: { ...createGate(), threshold: -20, depth: -30, hold: 10 },
    compressor: { ...createCompressor(), threshold: -24, ratio: 4, makeup: 3 },
    deesser: { ...createDeesser(), frequency: 3000, amount: 8 }
  };

  it('plays gate, compressor and de-esser live as the export renders them, bit for bit', async () => {
    const fixture = project([
      { audioId: 'noise.wav', start: 0, source: { start: 0, end: 2 }, eq: EQ, ...SLOTS },
      {
        audioId: 'tone.wav',
        start: 0.3,
        source: { start: 0, end: 2 },
        gain: 0.6,
        eq: EQ,
        compressor: { ...SLOTS.compressor, place: 'beforeEq' }
      }
    ]);
    const rendered = await engine.renderOffline(mix(fixture), { end: 1.5 });
    engine.setMix(mix(fixture));
    await ready(engine, ['c0', 'c1']);
    const starved = engine.ringStatus()?.starvedFrames ?? 0;

    const capture = engine.tap('master', 'capture');
    await capture.start();
    engine.play(0);
    await wait(900);
    engine.pause(0);
    const recording = await capture.stop();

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
    expect(compared).toBeGreaterThan(200);
    expect(engine.ringStatus().starvedFrames).toBe(starved);
  });

  it("reads what a playing clip's dynamics take away, slot by slot", async () => {
    // The noise peaks at -10.5 dB: the gate (opening at -8 dB) stays shut at its depth, 6 dB
    // down; the compressor after it reduces, and the de-esser hears the noise's high band
    const slots = {
      gate: { ...SLOTS.gate, threshold: -8, depth: -6 },
      compressor: { ...SLOTS.compressor, threshold: -30 },
      deesser: SLOTS.deesser
    };
    engine.setMix(
      mix(project([{ audioId: 'noise.wav', start: 0, source: { start: 0, end: 3 }, ...slots }]))
    );
    await ready(engine, ['c0']);
    const tap = engine.tap('c0', 'reduction');
    expect(tap.read()).toBeNull(); // the clip is tapped from now on

    engine.play(0);
    const reads = [];
    for (let read = 0; read < 12; read++) {
      await wait(50);
      reads.push(tap.read());
    }
    engine.pause(0);
    const playing = reads.slice(4);

    expect(playing.every(read => read.gate === -6)).toBe(true);
    expect(Math.max(...playing.map(read => read.compressor))).toBeLessThan(-1);
    expect(Math.max(...playing.map(read => read.deesser))).toBeLessThan(0);
    expect(Math.min(...playing.map(read => read.deesser))).toBeGreaterThanOrEqual(-8);
  });

  /**
   * The slots switched on and off, and the compressor moved, while a tone plays: through the mix,
   * or through a draft previewed over it (`change(slots)` sends them). The steps between two
   * samples steeper than the tone's own slope, as the edge-click test measures.
   */
  const clicksWhileSwitching = async change => {
    const LEVEL = 0.5;
    const HZ = 1000;
    const compressing = { ...SLOTS.compressor, threshold: -30, ratio: 8, makeup: 6 };
    const steps = [
      {},
      { gate: { ...SLOTS.gate, threshold: -60, depth: -40 } },
      { compressor: compressing },
      { deesser: { ...SLOTS.deesser, frequency: 2000 } },
      { compressor: { ...compressing, place: 'beforeEq' } },
      { compressor: compressing },
      { compressor: { ...compressing, makeup: 12 } },
      { deesser: null },
      { compressor: null },
      { gate: null }
    ];
    engine.setMix(mix(project([TONE])));
    await ready(engine, ['c0']);

    const capture = engine.tap('master', 'capture');
    await capture.start();
    engine.play(0);
    await wait(150);
    let slots = {};
    for (const step of steps) {
      slots = { ...slots, ...step };
      change(slots);
      await wait(120);
    }
    const recording = await capture.stop();
    engine.pause(0);
    engine.setPreview('c0', null);
    await wait(100);

    // The tone's own slope, with the makeup's 12 dB and the EQ's 3 on it
    const slope = LEVEL * 2 * Math.sin((Math.PI * HZ) / RATE) * 10 ** (15 / 20);
    const played = recording.blocks.filter(block => block.timeline !== null);
    const clicks = [];
    let previous = null;
    played.forEach(block => {
      block.channels[0].forEach((value, index) => {
        if (previous !== null && Math.abs(value - previous) > slope * 1.5) {
          clicks.push({ at: (block.timeline + index) / RATE, step: Math.abs(value - previous) });
        }
        previous = value;
      });
    });
    return { played: played.length, clicks };
  };
  const TONE = { audioId: 'tone.wav', start: 0, source: { start: 0, end: 3 }, eq: EQ };
  /** The tone's clip with these slots, as a draft previews it */
  const draft = slots => clipMix(createClip({ id: 'c0', rowId: 'r', ...TONE, ...slots }));

  it.each([
    ['in the mix', slots => engine.setMix(mix(project([{ ...TONE, ...slots }])))],
    ['in a draft previewed over it', slots => engine.setPreview('c0', draft(slots))]
  ])(
    'switches each slot on and off, and moves the compressor, %s while playing: no click',
    async (_, change) => {
      const { played, clicks } = await clicksWhileSwitching(change);

      expect(played).toBeGreaterThan(400);
      expect(clicks).toEqual([]);
    }
  );

  it("plays a draft's dynamics as they change while playing, and the clip's again without it", async () => {
    const NOISE = { audioId: 'noise.wav', start: 0, source: { start: 0, end: 3 } };
    engine.setMix(mix(project([NOISE])));
    await ready(engine, ['c0']);
    const tap = engine.tap('c0', 'reduction');
    tap.read();
    engine.play(0);
    await wait(300);

    /** What the slots take away once a change has settled: a read after its crossfade */
    const settled = async () => {
      await wait(50);
      tap.read();
      await wait(150);
      return tap.read();
    };
    const preview = slots =>
      engine.setPreview('c0', clipMix(createClip({ id: 'c0', rowId: 'r', ...NOISE, ...slots })));
    // The noise peaks at -10.5 dB: a gate opening at -8 dB stays shut at its depth
    const gate = { ...SLOTS.gate, threshold: -8, depth: -6 };
    const compressor = { ...SLOTS.compressor, threshold: -30 };
    const reads = [];
    preview({ gate });
    reads.push(await settled());
    preview({ gate, compressor });
    reads.push(await settled());
    preview({ gate, compressor, deesser: SLOTS.deesser });
    reads.push(await settled());
    preview({ gate: null, compressor: { ...compressor, on: false }, deesser: SLOTS.deesser });
    reads.push(await settled());
    engine.setPreview('c0', null);
    reads.push(await settled());
    engine.pause(0);

    const [gated, compressed, deessed, deesserAlone, clip] = reads;
    expect(gated).toEqual({ gate: -6, compressor: 0, deesser: 0 });
    expect(compressed.gate).toBe(-6);
    expect(compressed.compressor).toBeLessThan(-1);
    expect(compressed.deesser).toBe(0);
    expect(deessed.deesser).toBeLessThan(0);
    expect(deesserAlone).toMatchObject({ gate: 0, compressor: 0 });
    expect(deesserAlone.deesser).toBeLessThan(0);
    expect(clip).toEqual({ gate: 0, compressor: 0, deesser: 0 });
  });
});
