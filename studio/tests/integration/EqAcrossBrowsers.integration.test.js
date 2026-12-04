/**
 * The EQ across browsers (ADR 015): each band type alone, through the engine's EQ chain, against
 * the curve `eq.js` computes (the Audio EQ Cookbook, Web Audio's formulas). For each band:
 *
 * - `settled`: an impulse a second after the parameters are set, against `eq.js`: the filters'
 *   coefficients;
 * - `atOnce`: an impulse at once, against the settled one: whether the browser smooths the change;
 * - `nodeResponse`: the browser's own `getFrequencyResponse()` against `eq.js`: what it thinks its
 *   coefficients are;
 * - `samples`: outside Chromium, the impulse response sample by sample against Chromium's (written
 *   to .visual/eq-chromium/ when run there first): what magnitudes alone would not show (phase, a
 *   delay, the order of the sections).
 *
 * The largest difference in dB, over 20 Hz–20 kHz where the curve is within ±40 dB, goes to
 * .visual/measures/eq-<browser>.json. Manual, with VITE_EQ_ACROSS=1, in each browser (see
 * GoldensAcrossBrowsers for running Firefox).
 */
import { describe, it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { createEqChain, eqResponse } from '../../src/lib/audio/eq';
import { PROJECT_RATE } from '../../src/lib/audio/engine';
import { responseDb } from './signal';

const RATE = PROJECT_RATE;
const LENGTH = 32768;
const FREQUENCIES = Array.from({ length: 64 }, (_, i) => 20 * 1000 ** (i / 63));

const band = fields => ({ gain: 0, q: 1, on: true, ...fields });
const BANDS = {
  'peaking 1 kHz +6 dB': band({ type: 'peaking', frequency: 1000, gain: 6 }),
  'peaking 8 kHz −9 dB Q2': band({ type: 'peaking', frequency: 8000, gain: -9, q: 2 }),
  'peaking 15 kHz +6 dB': band({ type: 'peaking', frequency: 15000, gain: 6 }),
  'low shelf 200 Hz +6 dB': band({ type: 'lowshelf', frequency: 200, gain: 6 }),
  'high shelf 5 kHz −6 dB': band({ type: 'highshelf', frequency: 5000, gain: -6 }),
  'notch 3 kHz Q4': band({ type: 'notch', frequency: 3000, q: 4 }),
  ...Object.fromEntries(
    [12, 24, 48].flatMap(slope => [
      [
        `high cut 5 kHz ${slope} dB/oct`,
        band({ type: 'lowpass', frequency: 5000, q: 0.71, slope })
      ],
      [`low cut 200 Hz ${slope} dB/oct`, band({ type: 'highpass', frequency: 200, q: 0.71, slope })]
    ])
  ),
  'low cut 200 Hz resonant Q2': band({ type: 'highpass', frequency: 200, q: 2 })
};
/** The goldens' EQ, all its bands at once */
const GOLDEN_EQ = [
  band({ type: 'highpass', frequency: 120, q: 0.71, slope: 24 }),
  band({ type: 'peaking', frequency: 1000, gain: 6, q: 2 }),
  band({ type: 'notch', frequency: 3000, q: 4 }),
  band({ type: 'highshelf', frequency: 8000, gain: -9, q: 0.71 })
];

const browser = /Firefox/.test(navigator.userAgent)
  ? 'firefox'
  : /Chrome/.test(navigator.userAgent)
    ? 'chromium'
    : 'webkit';

/** The impulse response of an EQ, the impulse at `at` seconds after its parameters are set */
const impulseSamples = async (eq, at) => {
  const start = Math.round(at * RATE);
  const context = new OfflineAudioContext({
    numberOfChannels: 1,
    length: start + LENGTH,
    sampleRate: RATE
  });
  const impulse = context.createBuffer(1, start + 1, RATE);
  impulse.getChannelData(0)[start] = 1;
  const source = context.createBufferSource();
  source.buffer = impulse;
  const from = context.createGain();
  source.connect(from);
  const chain = createEqChain(context, from, context.destination);
  chain.set(eq);
  source.start(0);
  const rendered = await context.startRendering();
  return rendered.getChannelData(0).slice(start);
};

/** The gain of an EQ at each frequency, from its impulse response */
const impulseResponse = async (eq, at) =>
  responseDb(await impulseSamples(eq, at), {
    start: 0,
    length: LENGTH,
    frequencies: FREQUENCIES,
    sampleRate: RATE
  });

/** Chromium writes an impulse response; elsewhere it is compared with Chromium's, sample by sample */
const againstChromium = async (name, samples) => {
  const path = `.visual/eq-chromium/${name.replace(/[^a-z0-9]+/gi, '-')}.json`;
  if (browser === 'chromium') {
    await commands.writeFile(path, JSON.stringify(Array.from(samples.subarray(0, 4096))));
    return null;
  }
  const reference = JSON.parse(await commands.readFile(path));
  let worst = { difference: 0, at: 0 };
  reference.forEach((value, i) => {
    const difference = Math.abs(samples[i] - value);
    if (difference > worst.difference) worst = { difference, at: i };
  });
  // The same response one sample later or earlier: a delay rather than other coefficients
  const shifted = shift =>
    reference.reduce(
      (most, value, i) => Math.max(most, Math.abs((samples[i + shift] ?? 0) - value)),
      0
    );
  return { ...worst, ifOneLater: shifted(1), ifOneEarlier: shifted(-1) };
};

/** What the browser says its filters do, from getFrequencyResponse() of each */
const nodeResponse = eq => {
  const context = new OfflineAudioContext({ numberOfChannels: 1, length: 128, sampleRate: RATE });
  const from = context.createGain();
  const nodes = [];
  const createBiquadFilter = context.createBiquadFilter.bind(context);
  context.createBiquadFilter = () => {
    const node = createBiquadFilter();
    nodes.push(node);
    return node;
  };
  createEqChain(context, from, context.destination).set(eq);
  const frequencies = Float32Array.from(FREQUENCIES);
  const total = FREQUENCIES.map(() => 0);
  nodes.forEach(node => {
    const magnitude = new Float32Array(frequencies.length);
    node.getFrequencyResponse(frequencies, magnitude, new Float32Array(frequencies.length));
    magnitude.forEach((value, i) => (total[i] += 20 * Math.log10(value)));
  });
  return total;
};

/** The largest difference in dB where the curve is within ±40 dB, and where it is */
const largest = (measured, reference) => {
  let worst = { db: 0, at: null };
  measured.forEach((value, i) => {
    if (Math.abs(reference[i]) > 40) return;
    const difference = Math.abs(value - reference[i]);
    if (difference > worst.db) worst = { db: difference, at: Math.round(FREQUENCIES[i]) };
  });
  return { db: Number(worst.db.toFixed(4)), at: worst.at };
};

describe.runIf(import.meta.env.VITE_EQ_ACROSS)('EQ across browsers', () => {
  it(`measures each band type in ${browser}`, { timeout: 120000 }, async () => {
    const report = {};

    for (const [name, eqBand] of Object.entries(BANDS)) {
      const eq = { on: true, bands: [eqBand] };
      const curve = eqResponse(eq, FREQUENCIES, RATE);
      const settled = await impulseResponse(eq, 1);
      const atOnce = await impulseResponse(eq, 0);
      report[name] = {
        settled: largest(settled, curve),
        atOnce: largest(atOnce, settled),
        nodeResponse: largest(nodeResponse(eq), curve),
        samples: await againstChromium(name, await impulseSamples(eq, 1))
      };
    }

    const golden = { on: true, bands: GOLDEN_EQ };
    report["the goldens' EQ"] = {
      settled: largest(await impulseResponse(golden, 1), eqResponse(golden, FREQUENCIES, RATE)),
      samples: await againstChromium('goldens-eq', await impulseSamples(golden, 1))
    };

    await commands.writeFile(
      `.visual/measures/eq-${browser}.json`,
      JSON.stringify(report, null, 2)
    );
    // Each band, and the goldens' EQ
    expect(Object.keys(report)).toHaveLength(Object.keys(BANDS).length + 1);
  });
});
