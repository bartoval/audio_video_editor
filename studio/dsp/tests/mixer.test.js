/**
 * The WASM mixer (ADR 016) against the JS reference mixer (tests/integration) and against
 * lib/audio/eq.js's curves, in Node: src/lib/audio/mixer/mixer.wasm as committed.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  OfflineMixer,
  RECORD,
  copySource,
  createInstance,
  createMemory,
  record,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';
import { referenceMix } from '../../tests/integration/referenceMixer.js';
import { createClip, createProject } from '../../src/project';
import { fadeGain, fitFades, withEdgeFades } from '../../src/project/fades';
import { EDGE_FADE } from '../../src/project/mix';
import { bandResponse, bandSections } from '../../src/lib/audio/eq';

// Paths, not URLs: under happy-dom URL is not Node's
const here = path.dirname(fileURLToPath(import.meta.url));
const build = path.join(here, '..', 'build');
const bytes = readFileSync(
  path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm')
);
const RATE = 48000;

/** An AudioBuffer as the reference mixer reads one */
const buffer = channels => ({
  sampleRate: RATE,
  length: channels[0].length,
  numberOfChannels: channels.length,
  getChannelData: channel => channels[channel]
});

/** A source of `seconds`: partials and noise, different per seed; mono or stereo */
function source(seed, seconds, channelCount = 2) {
  const frames = Math.round(seconds * RATE);
  let noise = 1234 + seed * 77;
  const channels = Array.from({ length: channelCount }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    noise = (noise * 1664525 + 1013904223) >>> 0;
    const t = i / RATE;
    channels[0][i] =
      0.4 * Math.sin(2 * Math.PI * 110 * (seed + 1) * t) + 0.1 * (noise / 2 ** 32 - 0.5);
    if (channelCount === 2)
      channels[1][i] = 0.3 * Math.cos(2 * Math.PI * 523 * t) - 0.05 * (noise / 2 ** 32);
  }
  return buffer(channels);
}

const library = {
  a: source(0, 3),
  b: source(1, 4),
  c: source(2, 2, 1),
  d: source(3, 5)
};

/** Clips that start and end inside blocks, at fractions of a frame, with every pan and fade */
function project({ curves, edgeFades }) {
  const clip = (id, fields) =>
    createClip({ id, rowId: 'r', fadeInCurve: curves[0], fadeOutCurve: curves[1], ...fields });
  return {
    ...createProject(),
    edgeFades,
    clips: {
      k1: clip('k1', {
        audioId: 'a',
        start: 0,
        source: { start: 0, end: 2.5 },
        gain: 0.5,
        fadeIn: 0.3,
        fadeOut: 0.6
      }),
      k2: clip('k2', {
        audioId: 'b',
        start: 0.2503,
        source: { start: 0.5, end: 3.25 },
        gain: 0.8,
        pan: -1,
        fadeIn: 0.11
      }),
      k3: clip('k3', {
        audioId: 'c',
        start: 0.73331,
        source: { start: 0.1, end: 1.9 },
        gain: 0.7,
        pan: 0.37,
        fadeOut: 0.4
      }),
      k4: clip('k4', {
        audioId: 'd',
        start: 1.10007,
        source: { start: 1, end: 4.5 },
        gain: 0.3,
        pan: 1,
        fadeIn: 1,
        fadeOut: 1
      }),
      k5: clip('k5', {
        audioId: 'a',
        start: 1.5,
        source: { start: 2.9, end: 2.903 },
        gain: 0.9,
        pan: -0.6
      }),
      k6: clip('k6', {
        audioId: 'c',
        start: 2.000013,
        source: { start: 0, end: 1.5 },
        gain: 0.4,
        pan: -0.25,
        fadeIn: 0.05,
        fadeOut: 0.05
      }),
      k7: clip('k7', {
        audioId: 'b',
        start: 3,
        source: { start: 0, end: 1 },
        gain: 1,
        pan: 0.8,
        muted: true
      })
    }
  };
}

const mixer = new OfflineMixer(bytes, { sampleRate: RATE, maxBytes: 256 << 20 });

/**
 * A project's plan in the mixer: each library file copied once, a voice per clip, summed in the
 * order of the clip ids
 */
function plan(p, lib, edgeFade) {
  mixer.reset();
  const records = [record(RECORD.EDGE, -1, [p.edgeFades === false ? 0 : edgeFade])];
  const copied = new Map();
  Object.keys(p.clips)
    .sort()
    .forEach((id, order) => {
      const clip = p.clips[id];
      const file = lib[clip.audioId];
      if (!copied.has(clip.audioId))
        copied.set(clip.audioId, copySource(mixer.heap, mixer.memory, file));
      const first = Math.round(clip.source.start * RATE);
      const last = Math.min(Math.round(clip.source.end * RATE), file.length);
      records.push(
        ...voiceRecords(order, {
          start: clip.start,
          offset: first,
          length: Math.max(0, last - first),
          duration: (clip.source.end - clip.source.start) * clip.stretch,
          muted: clip.muted,
          order,
          gain: clip.gain,
          pan: clip.pan,
          fades: {
            in: clip.fadeIn,
            out: clip.fadeOut,
            inCurve: clip.fadeInCurve,
            outCurve: clip.fadeOutCurve
          },
          eq: clip.eq,
          solo: null
        }),
        sourceRecord(order, copied.get(clip.audioId), file.numberOfChannels, file.length, true)
      );
    });
  mixer.apply(records);
}

/** The module's mix of a project from `from` to `to` seconds */
function wasmMix(p, { from = 0, to }) {
  plan(p, library, EDGE_FADE);
  const fromFrame = Math.round(from * RATE);
  return mixer.render(fromFrame, Math.round(to * RATE) - fromFrame);
}

const maxDifference = ([l1, r1], [l2, r2]) => {
  let max = 0;
  for (let i = 0; i < l1.length; i++) {
    max = Math.max(max, Math.abs(l1[i] - l2[i]), Math.abs(r1[i] - r2[i]));
  }
  return max;
};

/**
 * The reference mixer's math with the fades from their formulas (project/fades.js fadeGain),
 * not from the 100-per-second points it joins with straight lines: what the module computes
 */
function formulaReference(p, { from = 0, to }) {
  const fromFrame = Math.round(from * RATE);
  const length = Math.round(to * RATE) - fromFrame;
  const out = [new Float64Array(length), new Float64Array(length)];
  const edge = p.edgeFades === false ? 0 : EDGE_FADE;

  for (const clip of Object.values(p.clips)) {
    if (clip.muted) continue;
    const file = library[clip.audioId];
    const first = Math.round(clip.source.start * RATE);
    const last = Math.min(Math.round(clip.source.end * RATE), file.length);
    const channels = Array.from({ length: file.numberOfChannels }, (_, c) =>
      file.getChannelData(c).subarray(first, last)
    );
    const duration = clip.source.end - clip.source.start;
    const f = fitFades(withEdgeFades(clip, duration, edge), duration);
    const envelope = time => {
      if (time < f.fadeIn) return fadeGain(f.fadeInCurve, time / f.fadeIn);
      const outStart = duration - f.fadeOut;
      if (f.fadeOut > 0 && time >= outStart)
        return fadeGain(f.fadeOutCurve, 1 - (time - outStart) / f.fadeOut);
      return 1;
    };
    const startFrame = Math.round(clip.start * RATE);

    for (let frame = 0; frame < length; frame++) {
      const position = fromFrame + frame - startFrame;
      if (position < 0) continue;
      if (position >= channels[0].length) break;
      const gain = clip.gain * envelope(position / RATE);
      const left = channels[0][position] * gain;
      const right = channels.length > 1 ? channels[1][position] * gain : left;
      let l, r;
      if (channels.length === 1) {
        const x = ((clip.pan + 1) / 2) * (Math.PI / 2);
        [l, r] = [left * Math.cos(x), left * Math.sin(x)];
      } else if (clip.pan <= 0) {
        const x = (clip.pan + 1) * (Math.PI / 2);
        [l, r] = [left + right * Math.cos(x), right * Math.sin(x)];
      } else {
        const x = clip.pan * (Math.PI / 2);
        [l, r] = [left * Math.cos(x), right + left * Math.sin(x)];
      }
      out[0][frame] += l;
      out[1][frame] += r;
    }
  }

  if (fromFrame > 0) {
    const declick = Math.round(0.004 * RATE);
    for (let frame = 0; frame < Math.min(declick, length); frame++) {
      out[0][frame] *= frame / declick;
      out[1][frame] *= frame / declick;
    }
  }
  return [Float32Array.from(out[0]), Float32Array.from(out[1])];
}

describe('the mixer against the reference mixer', () => {
  it('places, gains, pans and fades (linear, no edge fades) as the reference mixer does', () => {
    const p = project({ curves: ['linear', 'linear'], edgeFades: false });
    const range = { to: 5 };

    expect(
      maxDifference(wasmMix(p, range), referenceMix(p, library, { ...range, sampleRate: RATE }))
    ).toBeLessThan(1e-6);
  });

  it('fades every curve from its formula, with the 4 ms edge fades, from 0 and from inside', () => {
    for (const curves of [
      ['log', 's'],
      ['s', 'log'],
      ['linear', 'log']
    ]) {
      const p = project({ curves, edgeFades: true });
      for (const range of [{ to: 5 }, { from: 1.2345, to: 4.5 }]) {
        expect(maxDifference(wasmMix(p, range), formulaReference(p, range))).toBeLessThan(1e-6);
      }
    }
  });

  it('differs from the sampled fades of today by what their straight lines miss', () => {
    const p = project({ curves: ['log', 's'], edgeFades: true });
    const difference = maxDifference(
      wasmMix(p, { to: 5 }),
      referenceMix(p, library, { to: 5, sampleRate: RATE })
    );

    console.log(
      `formula fades vs the reference's sampled fades: max ${difference.toExponential(2)}`
    );
    expect(difference).toBeGreaterThan(1e-6);
  });

  it('starts a clip on its frame inside a block, and stops it on its last', () => {
    const p = {
      ...createProject(),
      edgeFades: false,
      clips: {
        x: createClip({
          id: 'x',
          rowId: 'r',
          audioId: 'a',
          start: 1000 / RATE,
          source: { start: 0, end: 300 / RATE },
          gain: 1
        })
      }
    };
    const [left] = wasmMix(p, { to: 2000 / RATE });

    expect([...left.subarray(990, 1000)].every(value => value === 0)).toBe(true);
    expect(left[1000]).not.toBe(0);
    expect(left[1299]).not.toBe(0);
    expect([...left.subarray(1300, 1400)].every(value => value === 0)).toBe(true);
  });
});

/** Magnitude of a signal's spectrum at a frequency, dB (a DFT at that one frequency) */
const levelAt = (signal, frequency) => {
  const w = (2 * Math.PI * frequency) / RATE;
  let re = 0;
  let im = 0;
  for (let n = 0; n < signal.length; n++) {
    re += signal[n] * Math.cos(w * n);
    im -= signal[n] * Math.sin(w * n);
  }
  return 10 * Math.log10(re * re + im * im);
};

const FREQUENCIES = Array.from({ length: 36 }, (_, i) => 30 * 2 ** (i / 4)).filter(f => f < 20000);

/** The impulse response of one band through the module, left channel */
function impulseResponse(band, frames = 1 << 16) {
  const left = new Float32Array(frames);
  left[0] = 1;
  const p = {
    ...createProject(),
    edgeFades: false,
    clips: {
      x: createClip({
        id: 'x',
        rowId: 'r',
        audioId: 'imp',
        start: 0,
        source: { start: 0, end: frames / RATE },
        gain: 1,
        eq: { on: true, bands: [{ on: true, slope: 12, ...band }] }
      })
    }
  };
  plan(p, { imp: buffer([left, new Float32Array(frames)]) }, 0);
  return mixer.render(0, frames)[0];
}

const BANDS = [
  { type: 'lowshelf', frequency: 80, gain: -2, q: 0.71 },
  { type: 'lowshelf', frequency: 300, gain: 12, q: 0.71 },
  { type: 'peaking', frequency: 120, gain: -3, q: 1.4 },
  { type: 'peaking', frequency: 3000, gain: 9, q: 18 },
  { type: 'peaking', frequency: 600, gain: -24, q: 0.3 },
  { type: 'notch', frequency: 1000, gain: 0, q: 8 },
  { type: 'highshelf', frequency: 10000, gain: 1.5, q: 0.71 },
  { type: 'highshelf', frequency: 2500, gain: -12, q: 0.71 },
  ...[12, 24, 48].flatMap(slope => [
    { type: 'highpass', frequency: 120, gain: 0, q: 0.71, slope },
    { type: 'highpass', frequency: 60, gain: 0, q: 4, slope },
    { type: 'lowpass', frequency: 6000, gain: 0, q: 0.71, slope },
    { type: 'lowpass', frequency: 1500, gain: 0, q: 2.5, slope }
  ])
];

describe('the EQ against lib/audio/eq.js', () => {
  let worstEq = 0;

  it.each(
    BANDS.map(band => [
      `${band.type} ${band.frequency} Hz ${band.gain} dB Q ${band.q} ${band.slope ?? 12} dB/oct`,
      band
    ])
  )('%s: the impulse response has eq.js curve within 0.01 dB', (_, band) => {
    const response = impulseResponse(band);
    const expected = bandResponse({ on: true, slope: 12, ...band }, FREQUENCIES, RATE);
    let worst = 0;
    FREQUENCIES.forEach((frequency, i) => {
      if (expected[i] < -40) return;
      worst = Math.max(worst, Math.abs(levelAt(response, frequency) - expected[i]));
    });
    worstEq = Math.max(worstEq, worst);
    expect(worst).toBeLessThan(0.01);
  });

  afterAll(() =>
    console.log(`EQ impulse responses vs eq.js: worst ${worstEq.toExponential(2)} dB`)
  );
});

/** Cookbook coefficients of one section, as eq.js computes them, normalized */
function sectionCoefficients({ type, frequency, gain, q }) {
  const w0 = (2 * Math.PI * Math.min(frequency, RATE / 2)) / RATE;
  const [c, s, A] = [Math.cos(w0), Math.sin(w0), 10 ** (gain / 40)];
  let k;
  if (type === 'lowpass' || type === 'highpass') {
    const alpha = s / (2 * q);
    const b = type === 'lowpass' ? (1 - c) / 2 : (1 + c) / 2;
    k = [b, type === 'lowpass' ? 1 - c : -(1 + c), b, 1 + alpha, -2 * c, 1 - alpha];
  } else {
    const alpha = s / (2 * q);
    k = [1 + alpha * A, -2 * c, 1 - alpha * A, 1 + alpha / A, -2 * c, 1 - alpha / A];
  }
  return k.map(value => value / k[3]);
}

describe('tails', () => {
  it('rings on after its source until its filters fall below 1e-10, then is released', () => {
    const bands = [
      { type: 'peaking', frequency: 100, gain: 24, q: 18, on: true, slope: 12 },
      { type: 'lowpass', frequency: 200, gain: 0, q: 4, on: true, slope: 48 }
    ];
    const frames = 1000;
    const left = new Float32Array(frames);
    left[0] = 1;
    const p = {
      ...createProject(),
      edgeFades: false,
      clips: {
        x: createClip({
          id: 'x',
          rowId: 'r',
          audioId: 'i',
          start: 0,
          source: { start: 0, end: frames / RATE },
          gain: 1,
          eq: { on: true, bands }
        })
      }
    };
    plan(p, { i: buffer([left, new Float32Array(frames)]) }, 0);

    // The module's output, block by block, until the voice is released
    mixer.apply([record(RECORD.PLAY, -1, [0], 0)]);
    const out = [];
    let released = -1;
    for (let block = 0; block < 4000 && released < 0; block++) {
      out.push(...mixer.instance.process(block * 128)[0]);
      if (mixer.status().sounding === 0) released = (block + 1) * 128;
    }

    // The same filters in plain JS double precision, run far longer
    const sections = bands.flatMap(bandSections).map(sectionCoefficients);
    const length = released + 48000 * 10;
    const signal = new Float64Array(length);
    signal[0] = 1;
    for (const [b0, b1, b2, , a1, a2] of sections) {
      let s1 = 0;
      let s2 = 0;
      for (let n = 0; n < length; n++) {
        const x = signal[n];
        const y = b0 * x + s1;
        s1 = b1 * x - a1 * y + s2;
        s2 = b2 * x - a2 * y;
        signal[n] = y;
      }
    }
    let after = 0;
    for (let n = released; n < length; n++) after = Math.max(after, Math.abs(signal[n]));
    let before = 0;
    for (let n = frames; n < released; n++) before = Math.max(before, Math.abs(out[n]));

    console.log(
      `released at frame ${released} (${(released / RATE).toFixed(2)} s after a 1000-frame source); loudest after: ${after.toExponential(2)}; loudest of its tail before: ${before.toExponential(2)}`
    );
    expect(released).toBeGreaterThan(frames + 48000 * 0.2);
    expect(after).toBeLessThan(1e-9);
    expect(before).toBeGreaterThan(1e-3);
  });
});

describe("the module's own math", () => {
  it('computes sin, cos and exp within a few units of the last place of JS Math', () => {
    const { dm_sin, dm_cos, dm_exp } = mixer.instance.exports;
    let worst = 0;
    for (let i = 0; i <= 20000; i++) {
      const x = (i / 20000) * 2 * Math.PI;
      worst = Math.max(worst, Math.abs(dm_sin(x) - Math.sin(x)), Math.abs(dm_cos(x) - Math.cos(x)));
      const y = -6 + (i / 20000) * 12;
      worst = Math.max(worst, Math.abs(dm_exp(y) - Math.exp(y)) / Math.exp(y));
    }
    expect(worst).toBeLessThan(5e-16);
  });
});

describe('determinism', () => {
  // The fixture runs on its own instance and memory: it builds its plan inside the module
  const fixtures = createInstance(bytes, createMemory(256 << 20));

  const fixture = (from, seconds) => {
    const pointer = fixtures.exports.fx_render(from, seconds) >>> 0;
    const frames = fixtures.exports.fx_frames();
    // A copy out of the shared memory: hashing reads a plain buffer
    return Uint8Array.from(new Uint8Array(fixtures.memory.buffer, pointer, frames * 8));
  };
  const hash = bytes => createHash('sha256').update(bytes).digest('hex');

  it('renders the fixture to the same bytes every time, and writes their hash', () => {
    const first = hash(fixture(0, 8));
    expect(hash(fixture(0, 8))).toBe(first);
    const inside = hash(fixture(1.5, 4));
    mkdirSync(build, { recursive: true });
    writeFileSync(
      path.join(build, 'hashes-node.json'),
      JSON.stringify({ 'fixture 0-8 s': first, 'fixture 1.5-5.5 s': inside }, null, 2)
    );
  });

  it.runIf(existsSync(path.join(build, 'native-fixture')))(
    'gives the native build the same bytes',
    () => {
      const dir = mkdtempSync(path.join(os.tmpdir(), 'mixer-'));
      const files = [path.join(dir, 'from0.raw'), path.join(dir, 'inside.raw')];
      execFileSync(path.join(build, 'native-fixture'), files, { stdio: 'inherit' });
      const pairs = [
        [fixture(0, 8), readFileSync(files[0])],
        [fixture(1.5, 4), readFileSync(files[1])]
      ];

      for (const [wasm, native] of pairs) {
        const a = new Float32Array(wasm.buffer, wasm.byteOffset, wasm.length / 4);
        const b = new Float32Array(native.buffer, native.byteOffset, native.length / 4);
        let differing = 0;
        let max = 0;
        for (let i = 0; i < a.length; i++) {
          if (a[i] !== b[i] || Object.is(a[i], -0) !== Object.is(b[i], -0)) differing++;
          max = Math.max(max, Math.abs(a[i] - b[i]));
        }
        console.log(`native vs WASM: ${differing} of ${a.length} samples differ, max ${max}`);
        expect(hash(wasm)).toBe(hash(native));
      }
    }
  );
});
