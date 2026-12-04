/**
 * The mixer's dynamics (ADR 024): each slot alone in double precision against the plain-JS
 * references (tests/integration/referenceDynamics.js) and against what it must do by definition;
 * then the chain through the mixer, in both orders. The numbers measured go to
 * dsp/build/dynamics.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BLOCK,
  MixerLink,
  OfflineMixer,
  RECORD,
  copySource,
  createInstance,
  createMemory,
  loopRecord,
  record,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';
import {
  DEESSER_CONSTANTS,
  butterworth,
  referenceCompressor,
  referenceDeesser,
  referenceGate,
  staticReduction
} from '../../tests/integration/referenceDynamics.js';
import { referenceEq } from '../../tests/integration/referenceMixer.js';
import { bandSections } from '../../src/lib/audio/eq.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const bytes = readFileSync(
  path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm')
);
const module = new WebAssembly.Module(bytes);
const fixtures = createInstance(module, createMemory(256 << 20));
const RATE = 48000;

const measured = {};
afterAll(() => {
  const build = path.join(here, '..', 'build');
  mkdirSync(build, { recursive: true });
  writeFileSync(path.join(build, 'dynamics.json'), JSON.stringify(measured, null, 2));
});

const gainOf = db => 10 ** (db / 20);
const dbOf = gain => 20 * Math.log10(gain);
const seeded = seed => () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 2 ** 32;
};

/** A stereo signal of `seconds`, each frame from `sample(i) → [left, right]` (float32, as files are) */
const stereo = (seconds, sample) => {
  const length = Math.round(seconds * RATE);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) [left[i], right[i]] = sample(i);
  return { left, right, length };
};

/** Noise whose level wanders between -50 and -5 dB, different on each channel */
const noise = seconds => {
  const random = seeded(3);
  let db = -30;
  return stereo(seconds, i => {
    if (i % 2400 === 0) db = -50 + 45 * random();
    const g = gainOf(db);
    return [g * (2 * random() - 1), g * (2 * random() - 1)];
  });
};

/** 1 kHz bursts of 80 ms at levels from -50 to 0 dB, 40 ms of silence between them */
const bursts = seconds =>
  stereo(seconds, i => {
    const at = i % 5760;
    const level = -50 + ((Math.floor(i / 5760) * 7) % 51);
    const value = at < 3840 ? gainOf(level) * Math.sin((2 * Math.PI * 1000 * i) / RATE) : 0;
    return [value, 0.5 * value];
  });

/**
 * Like speech: syllables of a voiced tone (120 to 220 Hz and its harmonics) under an envelope,
 * some hiss like sibilants, pauses on a low noise floor
 */
const speech = seconds => {
  const random = seeded(11);
  const syllable = 0.22 * RATE;
  let pitch = 150;
  let kind = 0;
  return stereo(seconds, i => {
    const at = i % syllable;
    if (at === 0) {
      pitch = 120 + 100 * random();
      kind = random();
    }
    const envelope = Math.sin((Math.PI * at) / syllable) ** 2;
    const floor = 0.0005 * (2 * random() - 1);
    let value = floor;
    if (kind < 0.6) {
      for (let h = 1; h <= 12; h++) {
        value += (0.3 / h) * envelope * Math.sin((2 * Math.PI * pitch * h * i) / RATE);
      }
    } else if (kind < 0.8) {
      value += 0.2 * envelope * (2 * random() - 1);
    }
    return [value, 0.9 * value];
  });
};

const SIGNALS = { noise: noise(3), bursts: bursts(3), speech: speech(3) };

/**
 * A slot of the module alone, one frame at a time, in double precision: what comes out, and the
 * reduction at each frame
 * @param {'gate' | 'compressor' | 'deesser'} kind
 * @param {{ left: Float32Array | Float64Array, right: Float32Array | Float64Array }} signal
 * @param {Record<string, number>} p
 */
function alone(kind, { left, right }, p) {
  const frames = left.length;
  const { exports, memory } = fixtures;
  const at = exports.fx_dynamics_buffer(frames) >>> 0;
  let view = new Float64Array(memory.buffer, at, frames * 3);
  for (let i = 0; i < frames; i++) {
    view[2 * i] = left[i];
    view[2 * i + 1] = right[i];
  }
  if (kind === 'gate') {
    exports.fx_gate(frames, p.threshold, p.depth, p.attack, p.hold, p.release, RATE);
  } else if (kind === 'compressor') {
    exports.fx_compressor(
      frames,
      p.threshold,
      p.ratio,
      p.knee,
      p.attack,
      p.release,
      p.makeup,
      RATE
    );
  } else {
    exports.fx_deesser(frames, p.frequency, p.amount, RATE);
  }
  view = new Float64Array(memory.buffer, at, frames * 3);
  return {
    left: Float64Array.from({ length: frames }, (_, i) => view[2 * i]),
    right: Float64Array.from({ length: frames }, (_, i) => view[2 * i + 1]),
    reduction: view.slice(2 * frames, 3 * frames)
  };
}

/** The largest difference between two results, outputs and reductions */
const farthest = (a, b) => {
  let worst = 0;
  for (const key of ['left', 'right', 'reduction']) {
    for (let i = 0; i < a[key].length; i++)
      worst = Math.max(worst, Math.abs(a[key][i] - b[key][i]));
  }
  return worst;
};

/** A signal whose magnitude is `db` in each of its segments: [seconds, db] (a square at Nyquist) */
const levels = segments => {
  const at = [];
  for (const [seconds, db] of segments) at.push(...Array(Math.round(seconds * RATE)).fill(db));
  return stereo(at.length / RATE, i => {
    const value = (i % 2 ? 1 : -1) * gainOf(at[i]);
    return [value, value];
  });
};

const COMPRESSORS = [
  { threshold: -18, ratio: 3, knee: 6, attack: 10, release: 100, makeup: 0 },
  { threshold: -30, ratio: 20, knee: 0, attack: 0.1, release: 10, makeup: 6 },
  { threshold: -40, ratio: 1.5, knee: 24, attack: 200, release: 2000, makeup: -3 }
];
const GATES = [
  { threshold: -45, depth: -80, attack: 1, hold: 50, release: 150 },
  { threshold: -30, depth: -20, attack: 0.05, hold: 0, release: 5 },
  { threshold: -60, depth: -40, attack: 50, hold: 500, release: 2000 }
];

describe('against the plain-JS references', () => {
  for (const [name, signal] of Object.entries(SIGNALS)) {
    it.each(COMPRESSORS.map((p, i) => [i, p]))(`compressor %i on ${name}, within 1e-9`, (i, p) => {
      const worst = farthest(alone('compressor', signal, p), referenceCompressor(signal, p, RATE));
      measured[`compressor ${i} on ${name}`] = worst;
      expect(worst).toBeLessThan(1e-9);
    });
    it.each(GATES.map((p, i) => [i, p]))(`gate %i on ${name}, within 1e-9`, (i, p) => {
      const worst = farthest(alone('gate', signal, p), referenceGate(signal, p, RATE));
      measured[`gate ${i} on ${name}`] = worst;
      expect(worst).toBeLessThan(1e-9);
    });
    it(`de-esser on ${name}, within 1e-9`, () => {
      const p = { frequency: 5000, amount: 9 };
      const worst = farthest(alone('deesser', signal, p), referenceDeesser(signal, p, RATE));
      measured[`de-esser on ${name}`] = worst;
      expect(worst).toBeLessThan(1e-9);
    });
  }
});

describe('compressor', () => {
  it.each([
    [-18, 3, 6],
    [-30, 20, 0],
    [-24, 4, 12],
    [-10, 1.5, 24]
  ])(
    'settles on the static curve (threshold %i, ratio %i, knee %i), -60 to 0 dBFS in 1 dB steps',
    (threshold, ratio, knee) => {
      const p = { threshold, ratio, knee, attack: 1, release: 50, makeup: 0 };
      let worst = 0;
      for (let level = -60; level <= 0; level++) {
        const out = alone('compressor', levels([[0.3, level]]), p);
        const settled = dbOf(Math.abs(out.left.at(-1)));
        const expected = level - staticReduction(level, p);
        worst = Math.max(worst, Math.abs(settled - expected));
      }
      measured[`static curve ${threshold}/${ratio}/${knee}`] = worst;
      expect(worst).toBeLessThan(0.01);
    }
  );

  it('reaches 63.2% of a step at its attack, and falls by as much at its release', () => {
    const p = { threshold: -30, ratio: 4, knee: 0, attack: 10, release: 100, makeup: 0 };
    const out = alone(
      'compressor',
      levels([
        [0.1, -40],
        [0.5, -10],
        [0.6, -40]
      ]),
      p
    );
    const [up, down] = [0.1 * RATE, 0.6 * RATE];
    const full = staticReduction(-10, p); // 15 dB
    const atAttack = out.reduction[up + p.attack * 48 - 1] / full;
    const settled = out.reduction[down - 1];
    const atRelease = out.reduction[down + p.release * 48 - 1] / settled;
    measured['compressor time constants'] = { atAttack, atRelease, settled };

    // The level is a float32 sample: within 1e-7 dB of -10
    expect(settled).toBeCloseTo(full, 6);
    expect(Math.abs(atAttack - (1 - Math.exp(-1)))).toBeLessThan(0.01 * (1 - Math.exp(-1)));
    expect(Math.abs(atRelease - Math.exp(-1))).toBeLessThan(0.01 * Math.exp(-1));
  });

  it('gives both channels one gain, from the louder', () => {
    const signal = stereo(0.5, i => {
      const s = Math.sin((2 * Math.PI * 440 * i) / RATE);
      return [gainOf(-6) * s, gainOf(-40) * s];
    });
    const out = alone('compressor', signal, COMPRESSORS[0]);
    let worst = 0;
    for (let i = 0; i < signal.length; i++) {
      if (Math.abs(signal.left[i]) < 1e-3) continue;
      worst = Math.max(
        worst,
        Math.abs(out.left[i] / signal.left[i] - out.right[i] / signal.right[i])
      );
    }
    expect(Math.max(...out.reduction)).toBeGreaterThan(5);
    expect(worst).toBeLessThan(1e-14);
  });

  it('leaves what stays under its knee exactly as it was, and adds its makeup exactly', () => {
    const quiet = stereo(0.5, i => {
      const s = Math.sin((2 * Math.PI * 300 * i) / RATE);
      return [gainOf(-25) * s, gainOf(-30) * s];
    });
    const p = { threshold: -18, ratio: 4, knee: 6, attack: 1, release: 50, makeup: 0 };
    const untouched = alone('compressor', quiet, p);
    const raised = alone('compressor', quiet, { ...p, makeup: 6 });

    expect(untouched.left).toEqual(Float64Array.from(quiet.left));
    expect(untouched.right).toEqual(Float64Array.from(quiet.right));
    expect(Math.max(...untouched.reduction)).toBe(0);
    let worst = 0;
    for (let i = 0; i < quiet.length; i++) {
      if (quiet.left[i] === 0) continue;
      worst = Math.max(worst, Math.abs(raised.left[i] / quiet.left[i] / gainOf(6) - 1));
    }
    expect(worst).toBeLessThan(1e-15);
  });
});

describe('gate', () => {
  const p = { threshold: -45, depth: -80, attack: 1, hold: 50, release: 150 };
  /** The first frame from `from` where the reduction is below `depth`'s, or above 0 */
  const openFrom = (reduction, from = 0) => reduction.findIndex((r, i) => i >= from && r < 80);
  const closeFrom = (reduction, from) => reduction.findIndex((r, i) => i >= from && r > 0);

  it('opens at its threshold and closes 3 dB below it, once its hold has passed', () => {
    const out = alone(
      'gate',
      levels([
        [0.1, -45.1],
        [0.1, -44.9],
        [0.2, -47.9],
        [0.2, -48.1]
      ]),
      p
    );
    const opened = openFrom(out.reduction);
    const below = 0.4 * RATE;
    // Once fully open: 80 dB falls under 1e-12 dB in about 32 ms
    const closed = closeFrom(out.reduction, opened + 0.05 * RATE);

    expect(opened).toBe(0.1 * RATE);
    // Open all through -47.9 dB (above where it closes), then closed `hold` after -48.1 dB
    expect(closed).toBe(below + p.hold * 48);
  });

  it('does not chatter on a level wobbling 1 dB around its threshold', () => {
    const wobble = Array.from({ length: 100 }, (_, i) => [0.005, i % 2 ? -46 : -44]);
    const out = alone('gate', levels([[0.05, -44], ...wobble]), p);
    const opened = openFrom(out.reduction);
    const settled = out.reduction.findIndex((r, i) => i > opened && r === 0);

    expect(closeFrom(out.reduction, settled)).toBe(-1);
  });

  it('turns the clip down by exactly its depth while closed', () => {
    const quiet = levels([[0.5, -60]]);
    const out = alone('gate', quiet, p);

    expect(out.reduction.every(r => r === 80)).toBe(true);
    let worst = 0;
    for (let i = 0; i < quiet.length; i++) {
      worst = Math.max(worst, Math.abs(out.left[i] / quiet.left[i] / gainOf(-80) - 1));
    }
    expect(worst).toBeLessThan(1e-14);
  });

  it('opens in its attack and closes in its release (63.2% of the way, in dB)', () => {
    const out = alone(
      'gate',
      levels([
        [0.1, -60],
        [0.3, -30],
        [1, -60]
      ]),
      p
    );
    const opened = 0.1 * RATE;
    const closing = 0.4 * RATE + p.hold * 48;
    const atAttack = out.reduction[opened + p.attack * 48 - 1] / 80;
    const atRelease = out.reduction[closing + p.release * 48 - 1] / 80;
    measured['gate time constants'] = { atAttack, atRelease };

    expect(Math.abs(atAttack - Math.exp(-1))).toBeLessThan(0.01 * Math.exp(-1));
    expect(Math.abs(atRelease - (1 - Math.exp(-1)))).toBeLessThan(0.01 * (1 - Math.exp(-1)));
  });
});

describe('de-esser', () => {
  const tone = (frequency, db) => i => gainOf(db) * Math.sin((2 * Math.PI * frequency * i) / RATE);
  /** A frequency's amplitude over frames [from, to) (a whole number of its cycles) */
  const amplitude = (channel, frequency, from, to) => {
    let [re, im] = [0, 0];
    for (let n = from; n < to; n++) {
      const angle = (2 * Math.PI * frequency * n) / RATE;
      re += channel[n] * Math.cos(angle);
      im += channel[n] * Math.sin(angle);
    }
    return (2 * Math.hypot(re, im)) / (to - from);
  };
  /** A section's response at a frequency, as a complex number */
  const response = ({ b, a }, frequency) => {
    const w = (2 * Math.PI * frequency) / RATE;
    const z = k => [Math.cos(-k * w), Math.sin(-k * w)];
    const sum = coefficients =>
      coefficients.reduce(([re, im], c, k) => [re + c * z(k)[0], im + c * z(k)[1]], [0, 0]);
    const [nr, ni] = sum(b);
    const [dr, di] = sum([1, ...a]);
    const d = dr * dr + di * di;
    return [(nr * dr + ni * di) / d, (ni * dr - nr * di) / d];
  };
  const times = ([ar, ai], [br, bi]) => [ar * br - ai * bi, ar * bi + ai * br];

  it('splits into low and high bands that add up flat, within 0.01 dB', () => {
    // An impulse below its floor: nothing is reduced, the crossover alone
    const impulse = stereo(0.2, i => (i === 0 ? [gainOf(-60), gainOf(-60)] : [0, 0]));
    const out = alone('deesser', impulse, { frequency: 6500, amount: 12 });
    let worst = 0;
    for (let k = 0; k < 60; k++) {
      const frequency = 20 * 1000 ** (k / 59);
      let [re, im] = [0, 0];
      out.left.forEach((value, n) => {
        re += value * Math.cos((2 * Math.PI * frequency * n) / RATE);
        im -= value * Math.sin((2 * Math.PI * frequency * n) / RATE);
      });
      worst = Math.max(worst, Math.abs(dbOf(Math.hypot(re, im) / gainOf(-60))));
    }
    measured['de-esser flatness, dB'] = worst;
    expect(Math.max(...out.reduction)).toBe(0);
    expect(worst).toBeLessThan(0.01);
  });

  it('turns a 7 kHz burst over a 300 Hz tone down by its amount, in the high band only', () => {
    const p = { frequency: 5000, amount: 6 };
    const low = tone(300, -20);
    const burst = tone(7000, -10);
    const signal = stereo(1.2, i => {
      const value = low(i) + (i >= 0.5 * RATE && i < 1 * RATE ? burst(i) : 0);
      return [value, value];
    });
    const out = alone('deesser', signal, p);
    // Settled inside the burst: 0.2 s, 60 cycles of 300 Hz and 1400 of 7 kHz
    const [from, to] = [0.7 * RATE, 0.9 * RATE];
    const g = gainOf(-p.amount);
    const lowpass = butterworth('low', p.frequency, RATE);
    const highpass = butterworth('high', p.frequency, RATE);
    const at7k = [lowpass, highpass].map(s => times(response(s, 7000), response(s, 7000)));
    const expected7k = Math.hypot(at7k[0][0] + g * at7k[1][0], at7k[0][1] + g * at7k[1][1]);
    const high = dbOf(amplitude(out.left, 7000, from, to) / gainOf(-10)) - dbOf(expected7k);
    const lowChange = dbOf(
      amplitude(out.left, 300, from, to) / amplitude(signal.left, 300, from, to)
    );
    measured['de-esser burst'] = { reduction: out.reduction[to], high, lowChange };

    expect(out.reduction.slice(from, to).every(r => r === p.amount)).toBe(true);
    expect(Math.abs(high)).toBeLessThan(0.05);
    expect(Math.abs(lowChange)).toBeLessThan(0.01);
  });

  it('leaves a vowel alone, and a signal under its floor', () => {
    // It starts over 10 ms, as a voice does: a start in one frame is broadband, a click the
    // de-esser rightly hears as high
    const vowel = stereo(1, i => {
      let value = 0;
      for (let h = 1; h <= 14; h++)
        value += (gainOf(-12) / h) * Math.sin((2 * Math.PI * 300 * h * i) / RATE);
      const onset = Math.min(1, i / (0.01 * RATE));
      return [onset * value, onset * value];
    });
    const quiet = stereo(1, i => [tone(7000, -55)(i), tone(7000, -55)(i)]);

    expect(Math.max(...alone('deesser', vowel, { frequency: 6500, amount: 12 }).reduction)).toBe(0);
    expect(Math.max(...alone('deesser', quiet, { frequency: 5000, amount: 12 }).reduction)).toBe(0);
  });

  it('starts from constants named in one place: the references use the same', () => {
    expect(DEESSER_CONSTANTS).toEqual({
      levelMs: 20,
      thresholdDb: -12,
      slope: 1.5,
      attackMs: 0.5,
      releaseMs: 60,
      floorDb: -50
    });
  });
});

describe('in the mixer', () => {
  const EQ = {
    on: true,
    bands: [
      { type: 'highpass', frequency: 80, gain: 0, q: 0.71, on: true, slope: 24 },
      { type: 'peaking', frequency: 3000, gain: 6, q: 1.5, on: true }
    ]
  };
  const SLOTS = {
    gate: { on: true, threshold: -50, depth: -30, attack: 1, hold: 30, release: 100 },
    compressor: {
      on: true,
      threshold: -24,
      ratio: 4,
      attack: 5,
      release: 80,
      knee: 6,
      makeup: 3,
      place: 'afterEq'
    },
    deesser: { on: true, frequency: 6000, amount: 8 }
  };

  /**
   * A signal played through one voice with these slots, from frame 0: the mixer's output, and
   * what its tap's reductions read
   */
  function mixed(signal, { eq = null, ...slots }, { tapped = false, plays = 1 } = {}) {
    const mixer = new OfflineMixer(module, {
      sampleRate: RATE,
      maxBytes: signal.length * 8 + (64 << 20)
    });
    const audio = {
      numberOfChannels: 2,
      length: signal.length,
      getChannelData: channel => (channel ? signal.right : signal.left)
    };
    const address = copySource(mixer.heap, mixer.memory, audio);
    mixer.apply([
      record(RECORD.EDGE, -1, [0]),
      ...voiceRecords(0, {
        start: 0,
        offset: 0,
        length: signal.length,
        duration: signal.length / RATE,
        muted: false,
        order: 0,
        gain: 1,
        pan: 0,
        fades: { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' },
        eq,
        solo: null,
        ...slots
      }),
      sourceRecord(0, address, 2, signal.length, true),
      ...(tapped ? [record(RECORD.TAP, 0)] : [])
    ]);
    const link = new MixerLink(mixer.memory, mixer.instance.layout);
    const blocks = Math.ceil(signal.length / BLOCK);
    const takes = [];
    let reductions = [0, 0, 0];
    for (let play = 0; play < plays; play++) {
      const offset = play * (blocks + 4) * BLOCK;
      mixer.apply([record(RECORD.PLAY, -1, [0], 0)]);
      const left = new Float32Array(blocks * BLOCK);
      const right = new Float32Array(blocks * BLOCK);
      for (let block = 0; block < blocks; block++) {
        const [l, r] = mixer.instance.process(offset + block * BLOCK);
        left.set(l, block * BLOCK);
        right.set(r, block * BLOCK);
      }
      reductions = link.reductions(0).most;
      takes.push({
        left: left.subarray(0, signal.length),
        right: right.subarray(0, signal.length)
      });
      mixer.apply([record(RECORD.PAUSE, -1, [], 0)]);
      for (let block = 0; block < 4; block++)
        mixer.instance.process(offset + (blocks + block) * BLOCK);
    }
    return { takes, reductions };
  }

  /** The chain in plain JS: slots in the order given, the EQ among them */
  const chain = (signal, order) => {
    let now = { left: Float64Array.from(signal.left), right: Float64Array.from(signal.right) };
    const sections = EQ.bands.flatMap(bandSections);
    for (const step of order) {
      if (step === 'eq') {
        now = {
          left: referenceEq(Float64Array.from(now.left), sections, RATE),
          right: referenceEq(Float64Array.from(now.right), sections, RATE)
        };
      } else if (step === 'gate') now = referenceGate(now, SLOTS.gate, RATE);
      else if (step === 'compressor') now = referenceCompressor(now, SLOTS.compressor, RATE);
      else now = referenceDeesser(now, SLOTS.deesser, RATE);
    }
    return now;
  };

  const farthestOut = (a, b) => {
    let worst = 0;
    for (const key of ['left', 'right']) {
      for (let i = 0; i < a[key].length; i++)
        worst = Math.max(worst, Math.abs(a[key][i] - b[key][i]));
    }
    return worst;
  };

  it.each([
    ['afterEq', ['gate', 'eq', 'compressor', 'deesser']],
    ['beforeEq', ['gate', 'compressor', 'eq', 'deesser']]
  ])('plays the chain in its order, the compressor %s', (place, order) => {
    const signal = SIGNALS.speech;
    const slots = { ...SLOTS, compressor: { ...SLOTS.compressor, place } };
    const [played] = mixed(signal, { eq: EQ, ...slots }).takes;
    const worst = farthestOut(played, chain(signal, order));
    measured[`chain, compressor ${place}`] = worst;
    // The mixer's output is float32
    expect(worst).toBeLessThan(2e-6);
  });

  it('plays the same with a slot off as without it, and a de-esser of no amount as none', () => {
    const signal = SIGNALS.speech;
    const [plain] = mixed(signal, {}).takes;
    const off = {
      gate: { ...SLOTS.gate, on: false },
      compressor: { ...SLOTS.compressor, on: false },
      deesser: { ...SLOTS.deesser, amount: 0 }
    };
    const [bypassed] = mixed(signal, off).takes;
    // Under its knee with no makeup: untouched
    const quiet = {
      ...signal,
      left: signal.left.map(v => v * 0.01),
      right: signal.right.map(v => v * 0.01)
    };
    const [quietPlain] = mixed(quiet, {}).takes;
    const [quietCompressed] = mixed(quiet, {
      compressor: { ...SLOTS.compressor, makeup: 0 }
    }).takes;

    expect(bypassed).toEqual(plain);
    expect(quietCompressed).toEqual(quietPlain);
  });

  it('starts its dynamics from rest at each play: two plays from 0 are the same', () => {
    const [first, second] = mixed(SIGNALS.speech, { eq: EQ, ...SLOTS }, { plays: 2 }).takes;

    expect(second).toEqual(first);
  });

  /**
   * A loop over [start, end) of the signal, on block boundaries, played from its start for two
   * passes: what the voice gives at each block (its tap, before the transport's fades)
   */
  function looped(signal, slots, [start, end]) {
    const mixer = new OfflineMixer(module, {
      sampleRate: RATE,
      maxBytes: signal.length * 8 + (64 << 20)
    });
    const audio = {
      numberOfChannels: 2,
      length: signal.length,
      getChannelData: channel => (channel ? signal.right : signal.left)
    };
    const address = copySource(mixer.heap, mixer.memory, audio);
    mixer.apply([
      record(RECORD.EDGE, -1, [0]),
      ...voiceRecords(0, {
        start: 0,
        offset: 0,
        length: signal.length,
        duration: signal.length / RATE,
        muted: false,
        order: 0,
        gain: 1,
        pan: 0,
        fades: { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' },
        eq: null,
        solo: null,
        ...slots
      }),
      sourceRecord(0, address, 2, signal.length, true),
      record(RECORD.TAP, 0),
      loopRecord({ start, end }),
      record(RECORD.PLAY, -1, [0], start)
    ]);
    const link = new MixerLink(mixer.memory, mixer.instance.layout);
    const blocks = (end - start) / BLOCK;
    const taps = [];
    for (let block = 0; block < 2 * blocks; block++) {
      mixer.instance.process(block * BLOCK);
      taps.push(link.voiceTap(BLOCK));
    }
    return [taps.slice(0, blocks), taps.slice(blocks)];
  }

  it("starts its gate and compressor from rest at a loop's wrap: the second pass is the first", () => {
    const loop = [200 * BLOCK, 500 * BLOCK];
    const slots = { gate: SLOTS.gate, compressor: SLOTS.compressor };
    // The way of measuring first: without dynamics the two passes are the same
    const [plainFirst, plainSecond] = looped(SIGNALS.speech, {}, loop);
    const [first, second] = looped(SIGNALS.speech, slots, loop);

    expect(plainSecond).toEqual(plainFirst);
    // Before the wrap the speech is loud: a gate and a compressor that went on would differ
    expect(second).toEqual(first);
  });

  it("publishes the tapped voice's reductions, slot by slot", () => {
    const { reductions } = mixed(SIGNALS.speech, { eq: EQ, ...SLOTS }, { tapped: true });
    measured['reductions read'] = reductions;

    expect(reductions[0]).toBeGreaterThan(20); // the gate, closed in the pauses
    expect(reductions[1]).toBeGreaterThan(1);
    expect(reductions[2]).toBeGreaterThan(0);
    expect(reductions.every(value => value <= 80)).toBe(true);
  });
});
