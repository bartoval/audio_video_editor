/**
 * The mixer's loudness meters (ADR 024) against the test signals of EBU Tech 3341 (loudness and
 * true peak) and Tech 3342 (loudness range) that are defined by a description: generated here
 * and played through the module (a clip at gain 1, centred, no fades), the master's meter read
 * after the blocks. The tolerances are the documents'.
 *
 * Not covered here: Tech 3341 case 6 (5.0 channels: the mixer meters the stereo it plays) and the
 * cases made of EBU's own programme files (3341 cases 7 and 8, 3342 cases 5 and 6).
 *
 * What each case read goes to dsp/build/loudness-ebu.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BLOCK,
  METER,
  MixerLink,
  OfflineMixer,
  RECORD,
  copySource,
  record,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';
import { loudnessOf, lufs } from '../../src/lib/audio/mixer/loudness.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(
  readFileSync(path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm'))
);
const RATE = 48000;

/** @type {Record<string, unknown>} */
const measured = {};
afterAll(() => {
  const build = path.join(here, '..', 'build');
  mkdirSync(build, { recursive: true });
  writeFileSync(path.join(build, 'loudness-ebu.json'), JSON.stringify(measured, null, 2));
});

/** Peak amplitude of a level in dBFS */
const amplitude = dbfs => 10 ** (dbfs / 20);

/**
 * A stereo signal of segments, the same on both channels: [seconds, dBFS] of a 1 kHz sine, or
 * [seconds, null] of silence; its phase runs on across segments
 * @param {Array<[number, number | null]>} segments
 */
const tones = segments => {
  const length = Math.round(segments.reduce((sum, [seconds]) => sum + seconds * RATE, 0));
  const data = new Float32Array(length);
  let at = 0;
  for (const [seconds, level] of segments) {
    const end = at + Math.round(seconds * RATE);
    for (; at < end; at++) {
      data[at] = level === null ? 0 : amplitude(level) * Math.sin((2 * Math.PI * 1000 * at) / RATE);
    }
  }
  return { length, data };
};

/** A sine of `cycles` frames a period, `amplitude` peak, starting at `degrees`, faded 10 ms in and out */
const sine = ({ frames = RATE, period, peak, degrees }) => {
  const data = new Float32Array(frames);
  const fade = RATE / 100;
  for (let i = 0; i < frames; i++) {
    const taper = Math.min(1, i / fade, (frames - 1 - i) / fade);
    data[i] = taper * peak * Math.sin((2 * Math.PI * i) / period + (degrees * Math.PI) / 180);
  }
  return { length: frames, data };
};

/**
 * The signal played through the mixer, `each(seconds, master)` after every block with the
 * master's meter; `resets` (frames) start the meter again there; `end` (a frame) stops it. The
 * last loudness read, with the reading it comes from (`raw`)
 * @param {{ length: number, data: Float32Array }} signal
 * @param {{ each?: (seconds: number, loudness: import('../../src/lib/audio/mixer/loudness.js').Loudness) => void, resets?: number[], tail?: number, end?: number }} [options]
 */
function play(signal, { each, resets = [], tail = 0, end } = {}) {
  const mixer = new OfflineMixer(module, {
    sampleRate: RATE,
    maxBytes: signal.length * 8 + (64 << 20)
  });
  const audio = { numberOfChannels: 2, length: signal.length, getChannelData: () => signal.data };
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
      solo: null
    }),
    sourceRecord(0, address, 2, signal.length, true),
    record(RECORD.PLAY, -1, [0], 0),
    // The play starts with the first block, at context frame 0
    ...(end === undefined ? [] : [record(RECORD.METER_END, -1, [end])])
  ]);
  const link = new MixerLink(mixer.memory, mixer.instance.layout);
  const read = () => loudnessOf(link.meters().master, RATE);
  const blocks = Math.ceil((signal.length + tail) / BLOCK);
  const pending = [...resets];
  for (let block = 0; block < blocks; block++) {
    if (pending.length && block * BLOCK >= pending[0]) {
      pending.shift();
      mixer.apply([record(RECORD.METER, METER.MASTER)]);
    }
    mixer.instance.process(block * BLOCK);
    each?.(((block + 1) * BLOCK) / RATE, read());
  }
  const raw = link.meters().master;
  return { ...loudnessOf(raw, RATE), raw };
}

/** Segments' starts, in frames */
const starts = segments =>
  segments
    .reduce((at, [seconds]) => [...at, at.at(-1) + Math.round(seconds * RATE)], [0])
    .slice(0, -1);

describe('loudness: EBU Tech 3341, minimum requirements', () => {
  it.each([
    [1, -23],
    [2, -33]
  ])('case %i: a 1 kHz sine at %i dBFS reads that loudness', (_, level) => {
    const { momentary, shortTerm, integrated } = play(tones([[20, level]]));
    measured[`3341 case ${_}`] = { momentary, shortTerm, integrated };

    expect(momentary).toBeCloseTo(level, 1);
    expect(shortTerm).toBeCloseTo(level, 1);
    expect(Math.abs(integrated - level)).toBeLessThanOrEqual(0.1);
  });

  it.each([
    [
      3,
      [
        [10, -36],
        [60, -23],
        [10, -36]
      ]
    ],
    [
      4,
      [
        [10, -72],
        [10, -36],
        [60, -23],
        [10, -36],
        [10, -72]
      ]
    ],
    [
      5,
      [
        [20, -26],
        [20.1, -20],
        [20, -26]
      ]
    ]
  ])('case %i: gates the integrated loudness to -23 LUFS', (_, segments) => {
    const { integrated } = play(tones(segments));
    measured[`3341 case ${_}`] = { integrated };

    expect(Math.abs(integrated + 23)).toBeLessThanOrEqual(0.1);
  });

  it('case 9: short-term -23 LUFS, constant after 3 s', () => {
    const segments = Array.from({ length: 5 }, () => [
      [1.34, -20],
      [1.66, -30]
    ]).flat();
    const read = [];
    play(tones(segments), {
      each: (seconds, { shortTerm }) => seconds >= 3 && read.push(shortTerm)
    });
    measured['3341 case 9'] = { shortTerm: [Math.min(...read), Math.max(...read)] };

    expect(Math.max(...read.map(value => Math.abs(value + 23)))).toBeLessThanOrEqual(0.1);
  });

  it('case 12: momentary -23 LUFS, constant after 1 s', () => {
    const segments = Array.from({ length: 25 }, () => [
      [0.18, -20],
      [0.22, -30]
    ]).flat();
    const read = [];
    play(tones(segments), {
      each: (seconds, { momentary }) => seconds >= 1 && read.push(momentary)
    });
    measured['3341 case 12'] = { momentary: [Math.min(...read), Math.max(...read)] };

    expect(Math.max(...read.map(value => Math.abs(value + 23)))).toBeLessThanOrEqual(0.1);
  });

  /**
   * Segments of a tone after a silence, the meter starting again with each: the most each reads
   * @param {Array<Array<[number, number | null]>>} parts
   * @param {'shortTermMax' | 'momentaryMax'} kind
   */
  const maxima = (parts, kind) => {
    const segments = parts.flat();
    const resets = starts(parts.map(part => [part.reduce((sum, [seconds]) => sum + seconds, 0)]));
    const found = [];
    const ends = resets.slice(1);
    const last = play(tones(segments), {
      resets,
      each: (seconds, loudness) => {
        // The value just before the next segment starts the meter again
        if (found.length < ends.length && seconds * RATE + BLOCK > ends[found.length]) {
          found.push(loudness[kind]);
        }
      }
    });
    // The last segment's, at the end
    return [...found, last[kind]];
  };

  it('case 10: the most short-term loudness of each of 20 segments is -23 LUFS', () => {
    const parts = Array.from({ length: 20 }, (_, i) => [
      [i * 0.15, null],
      [3, -23],
      [1, null]
    ]);
    const found = maxima(parts, 'shortTermMax');
    measured['3341 case 10'] = { shortTermMax: found };

    expect(found).toHaveLength(20);
    expect(Math.max(...found.map(value => Math.abs(value + 23)))).toBeLessThanOrEqual(0.1);
  });

  it('case 11: the most short-term loudness of each of 20 tones, -38 to -19 LUFS', () => {
    const parts = Array.from({ length: 20 }, (_, i) => [
      [i * 0.15, null],
      [3, -38 + i],
      [3 - i * 0.15, null]
    ]);
    const found = maxima(parts, 'shortTermMax');
    measured['3341 case 11'] = { shortTermMax: found };

    expect(found).toHaveLength(20);
    found.forEach((value, i) => expect(Math.abs(value - (-38 + i))).toBeLessThanOrEqual(0.1));
  });

  it('case 13: the most momentary loudness of each of 20 segments is -23 LUFS', () => {
    const parts = Array.from({ length: 20 }, (_, i) => [
      [i * 0.02, null],
      [0.4, -23],
      [1, null]
    ]);
    const found = maxima(parts, 'momentaryMax');
    measured['3341 case 13'] = { momentaryMax: found };

    expect(found).toHaveLength(20);
    expect(Math.max(...found.map(value => Math.abs(value + 23)))).toBeLessThanOrEqual(0.1);
  });

  it('case 14: the most momentary loudness of each of 20 tones, -38 to -19 LUFS', () => {
    const parts = Array.from({ length: 20 }, (_, i) => [
      [i * 0.02, null],
      [0.4, -38 + i],
      [0.4 - i * 0.02, null]
    ]);
    const found = maxima(parts, 'momentaryMax');
    measured['3341 case 14'] = { momentaryMax: found };

    expect(found).toHaveLength(20);
    found.forEach((value, i) => expect(Math.abs(value - (-38 + i))).toBeLessThanOrEqual(0.1));
  });
});

describe('true peak: EBU Tech 3341, cases 15 to 19', () => {
  it.each([
    [15, 4, 0.5, 0, -6],
    [16, 4, 0.5, 45, -6],
    [17, 6, 0.5, 60, -6],
    [18, 8, 0.5, 67.5, -6],
    [19, 4, 1.41, 45, 3]
  ])(
    'case %i: a sine of fs/%i, %f FFS at %f degrees, peaks at %i dBTP',
    (_, divider, peak, degrees, expected) => {
      const { truePeak } = play(sine({ period: divider, peak, degrees }));
      measured[`3341 case ${_}`] = { truePeak };

      // +0.2 / -0.4 dB
      expect(truePeak).toBeLessThanOrEqual(expected + 0.2);
      expect(truePeak).toBeGreaterThanOrEqual(expected - 0.4);
    }
  );
});

describe('true peak: EBU Tech 3341, cases 20 to 23', () => {
  /**
   * fs/6 at 0.5 FFS with a single period of fs/4 at 1.0 inside, continuous in phase, made at
   * 4 fs, low-pass filtered (a 20 kHz windowed sinc) and taken one frame in four from `offset`.
   * The filter takes a little of the single period: it peaks at -0.24 dBTP, not 0
   */
  const burst = offset => {
    const fast = 4 * RATE;
    const length = fast; // a second at 4 fs
    const signal = new Float64Array(length);
    let phase = 0;
    const start = Math.round(length / 2 / 24) * 24; // where fs/6 crosses zero
    for (let i = 0; i < length; i++) {
      const inBurst = i >= start && i < start + 16; // one period of fs/4 is 16 frames at 4 fs
      signal[i] = (inBurst ? 1 : 0.5) * Math.sin(phase);
      phase += (2 * Math.PI) / (inBurst ? 16 : 24);
    }
    const taps = 1025;
    const cutoff = 20000 / fast;
    const kernel = Float64Array.from({ length: taps }, (_, i) => {
      const n = i - (taps - 1) / 2;
      const sinc = n === 0 ? 2 * cutoff : Math.sin(2 * Math.PI * cutoff * n) / (Math.PI * n);
      const blackman =
        0.42 -
        0.5 * Math.cos((2 * Math.PI * i) / (taps - 1)) +
        0.08 * Math.cos((4 * Math.PI * i) / (taps - 1));
      return sinc * blackman;
    });
    const frames = Math.floor((length - offset) / 4);
    const data = new Float32Array(frames);
    for (let j = 0; j < frames; j++) {
      const at = j * 4 + offset;
      let sum = 0;
      for (let k = 0; k < taps; k++) {
        const t = at - k + (taps - 1) / 2;
        if (t >= 0 && t < length) sum += kernel[k] * signal[t];
      }
      data[j] = sum;
    }
    // Faded in and out, as the document asks
    const fade = RATE / 100;
    for (let j = 0; j < fade; j++) {
      data[j] *= j / fade;
      data[frames - 1 - j] *= j / fade;
    }
    return { length: frames, data };
  };

  it.each([20, 21, 22, 23])('case %i: the burst peaks at 0 dBTP', testCase => {
    const { truePeak } = play(burst(testCase - 20));
    measured[`3341 case ${testCase}`] = { truePeak };

    expect(truePeak).toBeLessThanOrEqual(0.2);
    expect(truePeak).toBeGreaterThanOrEqual(-0.4);
  });
});

describe('loudness range: EBU Tech 3342, cases 1 to 4', () => {
  it.each([
    [1, [-20, -30], 10],
    [2, [-20, -15], 5],
    [3, [-40, -20], 20],
    [4, [-50, -35, -20, -35, -50], 15]
  ])('case %i: tones at %j dBFS, 20 s each, range %i LU', (_, levels, expected) => {
    const { range } = play(tones(levels.map(level => [20, level])), { tail: 1.5 * RATE });
    measured[`3342 case ${_}`] = { range };

    expect(Math.abs(range - expected)).toBeLessThanOrEqual(1);
  });
});

describe('gating and loudness range against a direct computation', () => {
  /** A seeded generator: the same programme on every run */
  const random = (seed => () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 2 ** 32;
  })(24);

  /**
   * Integrated loudness and the range's percentiles by sorting every block (BS.1770-5, Tech
   * 3342), from K-weighting computed here: energies, as the meter publishes them
   */
  const direct = (data, frames) => {
    // K-weighting, the same coefficients (loudness.cpp), both channels alike
    const stage = ([b0, b1, b2, a1, a2], input) => {
      const output = new Float64Array(input.length);
      let x1 = 0;
      let x2 = 0;
      let y1 = 0;
      let y2 = 0;
      for (let i = 0; i < input.length; i++) {
        const y = b0 * input[i] + b1 * x1 + b2 * x2 - a2 * y2 - a1 * y1;
        [x2, x1, y2, y1] = [x1, input[i], y1, y];
        output[i] = y;
      }
      return output;
    };
    const pre = [
      1.53512485958697, -2.69169618940638, 1.19839281085285, -1.69065929318241, 0.73248077421585
    ];
    const rlb = [1, -2, 1, -1.99004745483398, 0.99007225036621];
    const weighted = stage(rlb, stage(pre, data.subarray(0, frames)));
    const sums = new Float64Array(frames + 1);
    for (let i = 0; i < frames; i++) sums[i + 1] = sums[i] + 2 * weighted[i] ** 2;
    const mean = (start, end) => (sums[end] - sums[start]) / (end - start);
    const floor = 10 ** ((-70 + 0.691) / 10);
    const steps = Math.floor(frames / 4800);

    const blocks = [];
    for (let step = 4; step <= steps; step++) blocks.push(mean(4800 * (step - 4), 4800 * step));
    const gated = blocks.filter(value => value > floor);
    const relative = (gated.reduce((sum, value) => sum + value, 0) / gated.length) * 0.1;
    const above = gated.filter(value => value > relative);

    const shortTerms = [];
    for (let step = 30; step <= steps; step++)
      shortTerms.push(mean(4800 * (step - 30), 4800 * step));
    const kept = shortTerms.filter(value => value >= floor);
    const threshold = (kept.reduce((sum, value) => sum + value, 0) / kept.length) * 0.01;
    const sorted = kept.filter(value => value >= threshold).sort((a, b) => a - b);
    const rank = share => Math.floor((sorted.length - 1) * share + 1 + 0.5);

    return {
      integrated: above.reduce((sum, value) => sum + value, 0) / above.length,
      rangeLow: sorted[rank(0.1) - 1],
      rangeHigh: sorted[rank(0.95) - 1]
    };
  };

  it('reads what sorting every block gives, over a programme spread across 55 LU', () => {
    // Tones of 0.3 to 2 s at -65 to -10 dBFS, and silences
    const segments = Array.from({ length: 120 }, () => [
      0.3 + 1.7 * random(),
      random() < 0.1 ? null : -65 + 55 * random()
    ]);
    const signal = tones(segments);
    const reading = play(signal).raw;
    const expected = direct(signal.data, reading.frames);
    measured['direct'] = {
      integrated: [lufs(reading.integrated), lufs(expected.integrated)],
      rangeLow: [lufs(reading.rangeLow), lufs(expected.rangeLow)],
      rangeHigh: [lufs(reading.rangeHigh), lufs(expected.rangeHigh)]
    };

    expect(Math.abs(lufs(reading.integrated) - lufs(expected.integrated))).toBeLessThan(0.001);
    // A bin's middle stands for its values: 0.005 LU at most
    expect(Math.abs(lufs(reading.rangeLow) - lufs(expected.rangeLow))).toBeLessThanOrEqual(0.0051);
    expect(Math.abs(lufs(reading.rangeHigh) - lufs(expected.rangeHigh))).toBeLessThanOrEqual(
      0.0051
    );
  });

  it('stops at the frame it is told, inside a block: nothing after it counts', () => {
    const segments = Array.from({ length: 30 }, () => [0.5 + random(), -50 + 40 * random()]);
    const program = tones(segments);
    const end = 20 * RATE + 77; // 77 frames into a block, 2477 into a step
    const length = end + RATE;
    // The programme, its last 250 ms a tone at -1 dBFS (the true peak's filter runs up to the
    // end); after the end a full-scale tone, or silence
    const before = i =>
      i < end - RATE / 4
        ? (program.data[i] ?? 0)
        : 0.89 * Math.sin((2 * Math.PI * 1000 * i) / RATE);
    const loud = Float32Array.from({ length }, (_, i) =>
      i < end ? before(i) : Math.sin((2 * Math.PI * 3000 * i) / RATE)
    );
    const quiet = Float32Array.from({ length }, (_, i) => (i < end ? before(i) : 0));
    const reading = play({ length, data: loud }, { end }).raw;
    const expected = direct(loud, end);
    let largest = 0;
    for (let i = 0; i < end; i++) largest = Math.max(largest, Math.abs(loud[i]));

    expect(reading.frames).toBe(end);
    expect(reading).toEqual(play({ length, data: quiet }, { end }).raw);
    expect(reading.samplePeak).toBe(largest);
    expect(Math.abs(lufs(reading.integrated) - lufs(expected.integrated))).toBeLessThan(0.001);
  });
});
