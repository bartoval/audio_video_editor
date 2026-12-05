/**
 * Master's limiter in the module (ADR 028) against its plain reference (tests/integration), and
 * what it promises: no sample over its ceiling, ever; its true peak (the ADR 024 meter) within
 * 0.1 dB of it; transparent under it, its input exactly `latency` frames late; its release; the
 * distortion of sines driven over it. What it measures goes to dsp/build/limiter.json.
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
  record,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';
import { loudnessOf } from '../../src/lib/audio/mixer/loudness.js';
import { limiterLatency, referenceLimiter } from '../../tests/integration/referenceLimiter.js';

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
  writeFileSync(path.join(build, 'limiter.json'), JSON.stringify(measured, null, 2));
});

/** The module's limiter over a stereo signal, `chunk` frames at a time */
function limited({ left, right }, { gain = 0, ceiling = -1, release = 100, chunk = BLOCK } = {}) {
  const frames = left.length;
  const { exports, memory } = fixtures;
  const at = exports.fx_dynamics_buffer(frames) >>> 0;
  let view = new Float64Array(memory.buffer, at, frames * 3);
  for (let i = 0; i < frames; i++) {
    view[2 * i] = left[i];
    view[2 * i + 1] = right[i];
  }
  const latency = exports.fx_limiter(frames, gain, ceiling, release, RATE, chunk);
  view = new Float64Array(memory.buffer, at, frames * 3);
  return {
    left: Float64Array.from({ length: frames }, (_, i) => view[2 * i]),
    right: Float64Array.from({ length: frames }, (_, i) => view[2 * i + 1]),
    reduction: view.slice(2 * frames, 3 * frames),
    latency
  };
}

const seeded = seed => () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;

/** Stereo float32 signals of `seconds`, each frame from `sample(i) → [left, right]` */
const stereo = (seconds, sample) => {
  const length = Math.round(seconds * RATE);
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  for (let i = 0; i < length; i++) [left[i], right[i]] = sample(i);
  return { left, right };
};

const noise = (seconds, level = 0.5) => {
  const random = seeded(17);
  return stereo(seconds, () => [level * (2 * random() - 1), level * (2 * random() - 1)]);
};
/** A sine three times over full scale, cut at ±1: what a clipped master sounds like */
const clipped = seconds =>
  stereo(seconds, i => {
    const x = Math.max(-1, Math.min(1, 3 * Math.sin((2 * Math.PI * 220 * i) / RATE)));
    return [x, -x];
  });
/** A logarithmic sweep from 20 Hz to 20 kHz */
const sweep = (seconds, level = 0.9) => {
  const frames = seconds * RATE;
  const k = Math.log(1000) / frames;
  return stereo(seconds, i => {
    const x = level * Math.sin(((2 * Math.PI * 20) / RATE) * ((Math.exp(k * i) - 1) / k));
    return [x, x];
  });
};
/** EBU Tech 3341's true-peak sines: fs/`period`, `peak` FFS, from `degrees` */
const tone = (seconds, period, peak, degrees) =>
  stereo(seconds, i => {
    const x = peak * Math.sin((2 * Math.PI * i) / period + (degrees * Math.PI) / 180);
    return [x, x];
  });

const MATERIALS = {
  'noise, +12 dB': [noise(2), { gain: 12 }],
  'clipped sine': [clipped(2), {}],
  'sweep, +6 dB': [sweep(2), { gain: 6 }],
  '3341 case 16 (fs/4 at 45°), +10 dB': [tone(1, 4, 0.5, 45), { gain: 10 }],
  '3341 case 17 (fs/6 at 60°), +10 dB': [tone(1, 6, 0.5, 60), { gain: 10 }],
  '3341 case 18 (fs/8 at 67.5°), +10 dB': [tone(1, 8, 0.5, 67.5), { gain: 10 }],
  '3341 case 19 (fs/4 at 45°, +3 dBTP)': [tone(1, 4, 1.41, 45), {}]
};

/**
 * The true peak the ADR 024 meter reads of a signal, dBTP: played with 10 ms fades, so that its
 * cut ends are not read as peaks
 */
function truePeak({ left, right }) {
  const mixer = new OfflineMixer(module, {
    sampleRate: RATE,
    maxBytes: left.length * 8 + (64 << 20)
  });
  const planes = [Float32Array.from(left), Float32Array.from(right)];
  const address = copySource(mixer.heap, mixer.memory, {
    numberOfChannels: 2,
    length: left.length,
    getChannelData: channel => planes[channel]
  });
  mixer.apply([
    record(RECORD.EDGE, -1, [0]),
    ...voiceRecords(0, {
      start: 0,
      offset: 0,
      length: left.length,
      duration: left.length / RATE,
      muted: false,
      order: 0,
      gain: 1,
      pan: 0,
      fades: { in: 0.01, out: 0.01, inCurve: 'linear', outCurve: 'linear' },
      eq: null,
      solo: null
    }),
    sourceRecord(0, address, 2, left.length, true),
    record(RECORD.PLAY, -1, [0], 0)
  ]);
  for (let at = 0; at < left.length + BLOCK; at += BLOCK) mixer.instance.process(at);
  return loudnessOf(new MixerLink(mixer.memory, mixer.instance.layout).meters().master, RATE)
    .truePeak;
}

/** Each output frame to float32, as the mixer hands it on */
const asOutput = ({ left, right }) => ({
  left: Float32Array.from(left),
  right: Float32Array.from(right)
});

describe('the limiter', () => {
  it('is late by 5 ms and the FIR, a whole number of blocks', () => {
    expect(limiterLatency(48000).latency).toBe(256);
    expect(limiterLatency(44100).latency).toBe(256);
    expect(limited(noise(0.01)).latency).toBe(256);
  });

  it.each(Object.keys(MATERIALS))('limits %s as its plain reference does, within 1e-9', name => {
    const [signal, options] = MATERIALS[name];
    // Half a second: the reference reads each gain's window in full
    const part = {
      left: signal.left.subarray(0, RATE / 2),
      right: signal.right.subarray(0, RATE / 2)
    };
    let worst = 0;
    for (const release of [10, 100, 1000]) {
      const module = limited(part, { ...options, release });
      const reference = referenceLimiter(part.left, part.right, { ...options, release });
      for (let i = 0; i < part.left.length; i++) {
        worst = Math.max(
          worst,
          Math.abs(module.left[i] - reference.left[i]),
          Math.abs(module.right[i] - reference.right[i])
        );
      }
    }
    measured[`against the reference: ${name}`] = worst;
    expect(worst).toBeLessThan(1e-9);
  });

  it('gives the same output whatever the frames it is handed at a time', () => {
    const [signal, options] = MATERIALS['noise, +12 dB'];
    const whole = limited(signal, { ...options, chunk: BLOCK });

    for (const chunk of [1, 37, 1000]) {
      const pieces = limited(signal, { ...options, chunk });
      expect(pieces.left).toEqual(whole.left);
      expect(pieces.right).toEqual(whole.right);
    }
  });

  it('never lets a sample over its ceiling', () => {
    let closest = -Infinity;
    for (const [signal, options] of Object.values(MATERIALS)) {
      for (const ceiling of [-1, -3, -6]) {
        for (const extra of [0, 12]) {
          const out = asOutput(
            limited(signal, { ...options, gain: (options.gain ?? 0) + extra, ceiling })
          );
          const limit = 10 ** (ceiling / 20);
          let most = 0;
          for (let i = 0; i < out.left.length; i++) {
            most = Math.max(most, Math.abs(out.left[i]), Math.abs(out.right[i]));
          }
          closest = Math.max(closest, 20 * Math.log10(most) - ceiling);
          expect(most).toBeLessThanOrEqual(limit);
        }
      }
    }
    measured['highest sample, dB from the ceiling'] = closest;
  });

  it('keeps its true peak within 0.1 dB of its ceiling', () => {
    const peaks = {};
    for (const [name, [signal, options]] of Object.entries(MATERIALS)) {
      peaks[name] = truePeak(asOutput(limited(signal, options))) + 1;
    }
    measured['true peak over the ceiling (dB), by material'] = peaks;
    for (const over of Object.values(peaks)) expect(over).toBeLessThanOrEqual(0.1);
  });

  it('plays its input `latency` frames late, bit for bit, while under its ceiling', () => {
    const quiet = noise(1, 0.3);
    const out = limited(quiet);

    for (let i = 0; i < quiet.left.length; i++) {
      const source = i - out.latency;
      expect(out.left[i]).toBe(source < 0 ? 0 : quiet.left[source]);
      expect(out.right[i]).toBe(source < 0 ? 0 : quiet.right[source]);
    }
  });

  it('lets an impulse out exactly `latency` frames later, at the ceiling when over it', () => {
    const impulse = level => stereo(0.05, i => (i === 1000 ? [level, -level] : [0, 0]));

    const quiet = limited(impulse(0.5));
    expect(quiet.left.findIndex(x => x !== 0)).toBe(1000 + quiet.latency);
    expect(quiet.left[1000 + quiet.latency]).toBe(0.5);

    const loud = limited(impulse(4));
    const peakAt = loud.left.reduce(
      (best, x, i) => (Math.abs(x) > Math.abs(loud.left[best]) ? i : best),
      0
    );
    expect(peakAt).toBe(1000 + loud.latency);
    expect(Math.abs(loud.left[peakAt])).toBeLessThanOrEqual(10 ** (-1 / 20));
    expect(Math.abs(loud.left[peakAt])).toBeGreaterThan(10 ** (-1.01 / 20));
  });

  it('lets go with its release: what is left of the reduction falls to e^-1 in one release', () => {
    // A burst 12 dB over the ceiling, then a constant level 20 dB under it
    const burst = RATE / 4;
    const signal = stereo(1.5, i => (i < burst ? [3.5, -3.5] : [0.09, -0.09]));
    const timing = {};
    for (const release of [50, 200]) {
      const out = limited(signal, { release });
      // The gain applied to each output frame, read off it
      const gainAt = n => out.left[n] / signal.left[n - out.latency];
      // Two lookaheads after the burst has come out, the gain only releases
      const from = burst + out.latency + 2 * out.latency;
      const later = from + Math.round((release / 1000) * RATE);
      const ratio = (1 - gainAt(later)) / (1 - gainAt(from));
      timing[`${release} ms`] = {
        reductionDb: -20 * Math.log10(gainAt(from)),
        laterDb: -20 * Math.log10(gainAt(later)),
        ratio
      };
      expect(ratio).toBeCloseTo(Math.exp(-1), 6);
    }
    measured['release: the reduction left (linear) one release later, against e^-1'] = timing;
  });

  it('distorts sines driven 6 dB over its ceiling by this much (THD, reported)', () => {
    const thd = {};
    for (const frequency of [50, 100, 1000]) {
      const signal = stereo(2, i => {
        const x = 10 ** ((-1 + 6) / 20) * Math.sin((2 * Math.PI * frequency * i) / RATE);
        return [x, x];
      });
      const { left } = limited(signal);
      // The second second: the limiter settled; harmonics 2 to 10 against the fundamental
      const part = left.subarray(RATE, 2 * RATE);
      const amplitude = h => {
        let re = 0;
        let im = 0;
        for (let i = 0; i < part.length; i++) {
          const phase = (2 * Math.PI * h * frequency * i) / RATE;
          re += part[i] * Math.cos(phase);
          im -= part[i] * Math.sin(phase);
        }
        return (2 * Math.hypot(re, im)) / part.length;
      };
      const fundamental = amplitude(1);
      let harmonics = 0;
      for (let h = 2; h <= 10 && h * frequency < RATE / 2; h++) harmonics += amplitude(h) ** 2;
      thd[`${frequency} Hz`] = { percent: (100 * Math.sqrt(harmonics)) / fundamental };
    }
    measured['THD of sines 6 dB over the ceiling (release 100 ms)'] = thd;
    for (const { percent } of Object.values(thd)) expect(percent).toBeLessThan(10);
  });
});
