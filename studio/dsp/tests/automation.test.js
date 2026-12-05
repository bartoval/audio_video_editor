/**
 * A clip's automation in the module (ADR 027): a lane read as a plain JavaScript reading reads
 * it, its values from the voice's frame alone (never from the blocks, nor from where a play
 * started), a split clip the same bits as the whole one, and no click where a lane moves: a gain
 * ramp, each switch's crossfade, a gate switched on inside a word.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  Heap,
  OfflineMixer,
  RECORD,
  copySource,
  createInstance,
  createMemory,
  record,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';
import { laneData } from '../../src/lib/audio/mixer/lanes.js';
import { AUTOMATABLE, AUTOMATION_PARAMS } from '../../src/project/automation.js';
import { createProject, createProjectStore } from '../../src/project/index.js';
import { mix } from '../../src/project/mix.js';
import { createCompressor, createDeesser, createGate } from '../../src/project/dynamics.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const bytes = readFileSync(
  path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm')
);
const module = new WebAssembly.Module(bytes);
const RATE = 48000;
const GRID = 16;
/** An automated switch's crossfade: 30 ms */
const WINDOW = 0.03 * RATE;

// --- A plain JavaScript reading of a lane (automation.cpp), points in a voice's frames ---

/** The offset at a frame: linear between points, the first before them, the last after */
function offsetAt(points, frame) {
  const last = points.length - 1;
  if (frame < points[0][0]) return points[0][1];
  if (frame >= points[last][0]) return points[last][1];
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (points[middle][0] <= frame) low = middle;
    else high = middle;
  }
  const [[t0, v0], [t1, v1]] = [points[low], points[high]];
  return v0 + ((v1 - v0) * (frame - t0)) / (t1 - t0);
}

/** The grid counts from the first frame of the voice's audio: frame + origin */
const cellOf = (frame, origin) => Math.floor((frame + origin) / GRID);
const nodeOffset = (points, node, origin) => offsetAt(points, node * GRID - origin);

/** Gain, pan and makeup: straight from node to node */
function moving(points, frame, origin, value = offset => offset) {
  const cell = cellOf(frame, origin);
  const a = value(nodeOffset(points, cell, origin));
  const b = value(nodeOffset(points, cell + 1, origin));
  return a + (b - a) * ((frame + origin - cell * GRID) / GRID);
}

/** Any other number: its cell's node, from the clip's value, kept in range */
function held(param, points, base, frame, origin) {
  const offset = nodeOffset(points, cellOf(frame, origin), origin);
  const { min, max } = AUTOMATABLE[param];
  const value = param === 'deesser.frequency' ? base * 2 ** offset : base + offset;
  return Math.min(max, Math.max(min, value));
}

/** A switch at `frames` frames from `from`: the share of the last WINDOW frames it was on */
function wets(points, from, frames) {
  const stepAt = at =>
    points.reduce((value, [time, step]) => (time <= at ? step : value), points[0][1]);
  // How many frames it was on from WINDOW - 1 frames before `from` up to each frame
  const first = from - WINDOW + 1;
  const on = [0];
  for (let at = first; at < from + frames; at++) on.push(on[on.length - 1] + (stepAt(at) ? 1 : 0));
  return Array.from({ length: frames }, (_, i) => (on[i + WINDOW] - on[i]) / WINDOW);
}

/** What the reference gives for a number at a frame */
function expected(param, points, { base, origin }, frame) {
  if (param === 'gain') return moving(points, frame, origin, offset => 10 ** (offset / 20));
  if (param === 'pan' || param === 'compressor.makeup') return moving(points, frame, origin);
  return held(param, points, base, frame, origin);
}

// --- The module's reading, through the fixture's export ---

const lanes = createInstance(bytes, createMemory(64 << 20));
const lanesHeap = new Heap(lanes.memory, lanes.layout.heap);

/** The module's values of a lane at `frames` frames of a voice from `from` */
function moduleLane(param, points, { base = 0, origin = 0, from = 0, frames }) {
  const { min, max } = AUTOMATABLE[param];
  const data = Float64Array.from([
    AUTOMATION_PARAMS.indexOf(param),
    points.length,
    min,
    max,
    ...points.flat()
  ]);
  const at = lanesHeap.alloc(data.byteLength);
  const out = lanesHeap.alloc(frames * 8);
  new Float64Array(lanes.memory.buffer, at, data.length).set(data);
  lanes.exports.fx_lane(at, base, origin, from, frames, WINDOW, out);
  const values = Float64Array.from(new Float64Array(lanes.memory.buffer, out, frames));
  lanesHeap.free(at);
  lanesHeap.free(out);
  return values;
}

/** Same numbers on every run */
const seeded = seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;

describe('a lane, as the module reads it', () => {
  const random = seeded(11);
  /** Points at whole frames, some on the same frame (a jump), offsets within ±range */
  const randomLane = (count, range, kind) => {
    const points = [];
    let frame = Math.floor(random() * 300) - 100;
    for (let i = 0; i < count; i++) {
      frame += random() < 0.15 ? 0 : 1 + Math.floor(random() * 900);
      const offset = kind === 'switch' ? (random() < 0.5 ? 0 : 1) : (2 * random() - 1) * range;
      points.push([frame, offset]);
    }
    return points;
  };
  const bases = {
    gain: 1,
    pan: 0,
    'gate.threshold': -40,
    'gate.depth': -20,
    'gate.attack': 1,
    'gate.hold': 20,
    'gate.release': 150,
    'compressor.threshold': -24,
    'compressor.ratio': 4,
    'compressor.attack': 10,
    'compressor.release': 100,
    'compressor.knee': 6,
    'compressor.makeup': 0,
    'deesser.frequency': 6000,
    'deesser.amount': 6
  };

  /** How far offsets go: dB and octaves in their own units, the rest over most of the range */
  const reach = param => {
    const { scale, min, max } = AUTOMATABLE[param];
    return scale === 'db' ? 24 : scale === 'octave' ? 3 : 0.6 * (max - min);
  };

  it.each(AUTOMATION_PARAMS)('reads %s as the plain reading does, within 1e-9', param => {
    const { kind } = AUTOMATABLE[param];
    let worst = 0;
    for (let trial = 0; trial < 6; trial++) {
      const points = randomLane(2 + Math.floor(random() * 12), reach(param), kind);
      const options = {
        base: bases[param] ?? 0,
        origin: [0, 7, 1000003][trial % 3],
        from: Math.floor(random() * 2000),
        frames: 3000
      };
      const values = moduleLane(param, points, options);
      const shares = kind === 'switch' ? wets(points, options.from, options.frames) : null;
      values.forEach((value, i) => {
        const want = shares ? shares[i] : expected(param, points, options, options.from + i);
        worst = Math.max(worst, Math.abs(value - want) / Math.max(1, Math.abs(want)));
      });
    }
    expect(worst).toBeLessThan(1e-9);
  });

  it('keeps a held number in its range, however far its lane goes', () => {
    const far = [
      [0, -5000],
      [100, 5000]
    ];
    const frequency = moduleLane('deesser.frequency', far, { base: 6000, frames: 200 });
    const threshold = moduleLane('gate.threshold', far, { base: -40, frames: 200 });

    expect([frequency[0], frequency[199]]).toEqual([2000, 12000]);
    expect([threshold[0], threshold[199]]).toEqual([-80, 0]);
  });

  it('reads a lane in pieces as it reads it whole: a value depends on its frame alone', () => {
    const points = randomLane(10, 12, 'number');
    const whole = moduleLane('gain', points, { origin: 5, frames: 4000 });
    const pieces = [];
    for (let from = 0; from < 4000;) {
      const frames = Math.min(4000 - from, 1 + Math.floor(random() * 200));
      pieces.push(...moduleLane('gain', points, { origin: 5, from, frames }));
      from += frames;
    }
    expect(Float64Array.from(pieces)).toEqual(whole);
  });
});

// --- Voices with lanes in the mixer ---

const FADES = { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' };

/** A sound with something for every slot: a voice's partials, noise for the de-esser */
const LENGTH = 2 * RATE;
const random = seeded(5);
const material = [0, 1].map(channel =>
  Float32Array.from({ length: LENGTH }, (_, i) => {
    const t = i / RATE;
    const word = Math.sin(Math.PI * Math.min(1, t / 0.7)) ** 2;
    return (
      0.3 * word * Math.sin(2 * Math.PI * (180 + 40 * channel) * t) +
      0.1 * Math.sin(2 * Math.PI * 2400 * t) +
      0.08 * (2 * random() - 1)
    );
  })
);
/** Silence, a tone from 0.2 to 1.2 s (a word), silence */
const word = Float32Array.from({ length: LENGTH }, (_, i) =>
  i >= 0.2 * RATE && i < 1.2 * RATE ? 0.5 * Math.sin((2 * Math.PI * 300 * i) / RATE) : 0
);
/** A level that never moves, to read a gain off */
const level = new Float32Array(LENGTH).fill(0.5);

/** A mixer with `channels` in memory: the mixer, and where its source is */
function mixerOf(channels) {
  const mixer = new OfflineMixer(module, { sampleRate: RATE, maxBytes: 64 << 20 });
  const address = copySource(mixer.heap, mixer.memory, {
    numberOfChannels: channels.length,
    length: LENGTH,
    getChannelData: channel => channels[channel]
  });
  mixer.apply([record(RECORD.EDGE, -1, [0])]);
  return { mixer, source: { address, channels: channels.length } };
}

/** A voice on the source, its lanes (clip seconds) written into the mixer's memory */
function voice({ mixer, source }, slot, { automation = {}, start = 0, offset = 0, ...fields }) {
  const { data, count } = laneData(automation, RATE);
  const address = count ? mixer.heap.alloc(data.byteLength) : 0;
  if (count) new Float64Array(mixer.memory.buffer, address, data.length).set(data);
  const length = fields.length ?? LENGTH - offset;
  return [
    ...voiceRecords(slot, {
      start,
      offset,
      length,
      duration: length / RATE,
      muted: false,
      order: slot,
      gain: 1,
      pan: 0,
      fades: FADES,
      eq: null,
      solo: null,
      automation,
      lanes: { address, count },
      ...fields
    }),
    sourceRecord(slot, source.address, source.channels, LENGTH, true)
  ];
}

/** One voice played from `from` for `frames`: [left, right] */
function play(channels, fields, { frames = LENGTH, from = 0 } = {}) {
  const setup = mixerOf(channels);
  setup.mixer.apply(voice(setup, 0, fields));
  return setup.mixer.render(from, frames);
}

/** Where two renders differ: the first frame, and by how much at most */
function differences(a, b) {
  let first = -1;
  let most = 0;
  for (let i = 0; i < a.length; i++) {
    if (Object.is(a[i], b[i])) continue;
    if (first < 0) first = i;
    most = Math.max(most, Math.abs(a[i] - b[i]));
  }
  return { first, most };
}
const SAME = { first: -1, most: 0 };

const EQ = { on: true, bands: [{ type: 'peaking', frequency: 2400, gain: 12, q: 1, on: true }] };
/** Lanes on everything a voice has: moving, held and switched */
const EVERYTHING = {
  gain: [
    [0.1, 0],
    [0.12, -6],
    [0.5, -6],
    [0.52, 3]
  ],
  pan: [
    [0, 0],
    [0.8, 0.7]
  ],
  'eq.on': [
    [0.6, 1],
    [0.7, 0]
  ],
  'gate.on': [
    [0.2, 0],
    [0.4, 1]
  ],
  'gate.threshold': [
    [0.1, 0],
    [0.9, -20]
  ],
  'compressor.ratio': [
    [0, 0],
    [1, 8]
  ],
  'compressor.makeup': [
    [0.3, 0],
    [0.6, 6]
  ],
  'deesser.frequency': [
    [0, 0],
    [1, 1]
  ],
  'deesser.amount': [
    [0.2, 0],
    [0.4, -6]
  ]
};
const SLOTS = {
  eq: EQ,
  gate: { ...createGate(), on: false, threshold: -30 },
  compressor: { ...createCompressor(), threshold: -30, ratio: 4 },
  deesser: { ...createDeesser(), frequency: 3000, amount: 9 }
};

describe('a voice with lanes', () => {
  it('plays the same samples moved by a few frames: its lanes never follow the blocks', () => {
    const shift = 37;
    const [early] = play(material, { ...SLOTS, automation: EVERYTHING }, { frames: 1.2 * RATE });
    const [late] = play(
      material,
      { ...SLOTS, automation: EVERYTHING, start: shift / RATE },
      { frames: 1.2 * RATE + shift }
    );

    expect(differences(late.subarray(shift), early)).toEqual(SAME);
  });

  it('gives a play started inside the clip the values the whole play has there', () => {
    const lanes = { gain: EVERYTHING.gain, pan: EVERYTHING.pan };
    const [whole] = play(material, { automation: lanes }, { frames: RATE });
    // Past the transport's fade-in (4 ms) of a play that starts inside the timeline
    const from = 20000 + 5;
    const fadeIn = 0.004 * RATE;
    const [part] = play(material, { automation: lanes }, { from, frames: RATE - from });

    expect(differences(part.subarray(fadeIn), whole.subarray(from + fadeIn))).toEqual(SAME);
  });

  it('crosses a whole range at its level, with ramps of 20 ms and no step', () => {
    const lanes = {
      gain: [
        [0.5 - 0.02, 0],
        [0.5, -4],
        [1, -4],
        [1 + 0.02, 0]
      ]
    };
    const [left] = play([level, level], { automation: lanes }, { frames: 1.5 * RATE });
    let steepest = 0;
    for (let i = 1; i < left.length; i++)
      steepest = Math.max(steepest, Math.abs(left[i] - left[i - 1]));

    // 0.5 at 0 dB; -4 dB inside; the steepest step is the ramp's, 4 dB over 960 frames
    const at = seconds => left[Math.round(seconds * RATE)];
    expect(at(0.4)).toBe(0.5);
    expect(at(0.75)).toBeCloseTo(0.5 * 10 ** (-4 / 20), 7);
    expect(at(1.1)).toBe(0.5);
    expect(steepest).toBeLessThan(0.5 * (Math.LN10 / 20) * (4 / (0.02 * RATE)) * 1.01);
  });

  it('keeps every value in its range, however far its lane goes', () => {
    const lanes = {
      gain: [[0, 40]],
      pan: [[0, -3]]
    };
    const [left, right] = play([level, level], { gain: 0.5, automation: lanes }, { frames: 2048 });

    // +12 dB at most; all the way left: both channels on the left
    expect(left[1000]).toBeCloseTo(2 * 0.5 * 10 ** (12 / 20), 6);
    expect(right[1000]).toBe(0);
  });
});

describe('a split clip', () => {
  const tone = Float32Array.from(
    { length: LENGTH },
    (_, i) => 0.4 * Math.sin((2 * Math.PI * 330 * i) / RATE)
  );

  /** The project's clips as voices on the tone: what the engine sends for each */
  function playMix({ clips }) {
    const setup = mixerOf([tone, tone]);
    const ids = Object.keys(clips).sort();
    setup.mixer.apply(
      ids.flatMap((id, slot) => {
        const clip = clips[id];
        const offset = Math.round(clip.offset * RATE);
        return voice(setup, slot, {
          start: clip.start,
          offset,
          length: Math.round((clip.offset + clip.duration) * RATE) - offset,
          gain: clip.gain,
          pan: clip.pan,
          automation: clip.automation
        });
      })
    );
    return setup.mixer.render(0, 1.6 * RATE);
  }

  // Inside the range, inside its ramp, and on no frame of the grid
  it.each([0.6 + 5 / RATE, 0.29 + 3 / RATE])('plays as the whole clip did, split at %s s', time => {
    const store = createProjectStore({ ...createProject(), edgeFades: false, rows: [{ id: 'r' }] });
    const run = command => expect(store.execute(command)).toMatchObject({ ok: true });
    run({
      type: 'clip.add',
      clip: { id: 'c', rowId: 'r', audioId: 'tone', start: 0, source: { start: 0, end: 1.5 } }
    });
    run({
      type: 'clip.setInRange',
      clipId: 'c',
      range: { start: 0.3, end: 0.9 },
      offsets: { gain: -4 }
    });
    run({
      type: 'clip.setAutomation',
      clipId: 'c',
      param: 'pan',
      points: [
        [0, -0.5],
        [1.5, 0.5]
      ]
    });
    const whole = playMix(mix(store.getProject()));
    run({ type: 'clip.split', clipId: 'c', time, ids: ['a', 'b'] });
    const halves = playMix(mix(store.getProject()));

    expect(differences(halves[0], whole[0])).toEqual(SAME);
    expect(differences(halves[1], whole[1])).toEqual(SAME);
  });
});

describe('a switch', () => {
  const T1 = 0.3;
  const T2 = 0.6;
  /** The share heard of a switch on from T1 to T2: whole frames of the last 30 ms */
  const share = frame => {
    const [on, off] = [Math.round(T1 * RATE), Math.round(T2 * RATE)];
    const from = Math.max(frame - WINDOW + 1, on);
    const to = Math.min(frame + 1, off);
    return Math.max(0, to - from) / WINDOW;
  };
  const CASES = {
    'eq.on': { eq: EQ },
    'gate.on': { gate: { ...createGate(), threshold: -6, depth: -40 } },
    'compressor.on': { compressor: { ...createCompressor(), threshold: -40, ratio: 10 } },
    'deesser.on': { deesser: { ...createDeesser(), frequency: 2000, amount: 12 } }
  };

  it.each(Object.keys(CASES))(
    'crossfades %s over 30 ms from its step: never a jump between its two sounds',
    param => {
      const options = { frames: RATE };
      const [on] = play(material, { ...CASES[param], automation: { [param]: [[0, 1]] } }, options);
      const [off] = play(material, { ...CASES[param], automation: { [param]: [[0, 0]] } }, options);
      const stepped = {
        [param]: [
          [0, 0],
          [T1, 1],
          [T2, 0]
        ]
      };
      const [heard] = play(material, { ...CASES[param], automation: stepped }, options);

      let worst = 0;
      let apart = 0;
      heard.forEach((value, i) => {
        worst = Math.max(worst, Math.abs(value - (off[i] + share(i) * (on[i] - off[i]))));
        apart = Math.max(apart, Math.abs(on[i] - off[i]));
      });
      // The slot changes the sound; the switch is heard only as that crossfade
      expect(apart).toBeGreaterThan(0.05);
      expect(worst).toBeLessThan(1e-6);
    }
  );

  it('switches a gate on inside a word without ducking it: the gate ran all along', () => {
    const gate = { ...createGate(), threshold: -30, depth: -40, attack: 10 };
    const frames = 563 * 128;
    const [dry] = play([word, word], {}, { frames });
    const lane = {
      'gate.on': [
        [0, 0],
        [0.6, 1]
      ]
    };
    const [laned] = play([word, word], { gate, automation: lane }, { frames });

    // Its own switch, by contrast, starts it closed there: the word dips while it opens
    const setup = mixerOf([word, word]);
    setup.mixer.apply(voice(setup, 0, { gate: { ...gate, on: false } }));
    const switched = new Float32Array(frames);
    setup.mixer.apply([record(RECORD.PLAY, -1, [0], 0)]);
    for (let at = 0; at < switched.length; at += 128) {
      if (at === 0.6 * RATE) setup.mixer.apply(voice(setup, 0, { gate }));
      switched.set(setup.mixer.instance.process(at)[0], at);
    }
    const dip = differences(switched, dry);

    expect(differences(laned, dry)).toEqual(SAME);
    expect(dip.first).toBeGreaterThanOrEqual(0.6 * RATE);
    expect(dip.most).toBeGreaterThan(0.05);
  });
});
