/**
 * The mixer's dynamics (ADR 024) in plain JavaScript, written apart from the module as the
 * reference mixer is, from the same definitions: the module must give what these give. Each
 * takes a stereo signal and returns it processed, with the reduction (dB) at each frame.
 */

const dbOf = gain => 20 * Math.log10(gain);
const gainOf = db => 10 ** (db / 20);
/** A one-pole's coefficient: 63% of a step in `ms` */
const pole = (ms, rate) => Math.exp(-1 / ((ms / 1000) * rate));
const level = (left, right, i) => Math.max(Math.abs(left[i]), Math.abs(right[i]));

/**
 * @typedef {{ left: Float64Array | Float32Array, right: Float64Array | Float32Array }} Stereo
 * @typedef {{ left: Float64Array, right: Float64Array, reduction: Float64Array }} Processed
 */

/** @param {number} length */
const processed = length => ({
  left: new Float64Array(length),
  right: new Float64Array(length),
  reduction: new Float64Array(length)
});

/**
 * Two states: open at the threshold, closed 3 dB below once `hold` has passed; its gain between
 * 0 dB and `depth`, smoothed in dB (attack opening, release closing). It starts closed.
 * @param {Stereo} signal
 * @param {{ threshold: number, depth: number, attack: number, hold: number, release: number }} gate
 * @param {number} rate
 * @returns {Processed}
 */
export function referenceGate({ left, right }, { threshold, depth, attack, hold, release }, rate) {
  const out = processed(left.length);
  const opensAt = gainOf(threshold);
  const closesAt = gainOf(threshold - 3);
  const holdFrames = Math.round((hold / 1000) * rate);
  const [opening, closing] = [pole(attack, rate), pole(release, rate)];
  let open = false;
  let held = 0;
  let gain = depth;
  for (let i = 0; i < left.length; i++) {
    const now = level(left, right, i);
    if (!open && now >= opensAt) {
      open = true;
      held = holdFrames;
    } else if (open && now >= closesAt) {
      held = holdFrames;
    } else if (open && held > 0) {
      held -= 1;
    } else if (open) {
      open = false;
    }
    const target = open ? 0 : depth;
    const k = target > gain ? opening : closing;
    gain = k * gain + (1 - k) * target;
    out.left[i] = left[i] * gainOf(gain);
    out.right[i] = right[i] * gainOf(gain);
    out.reduction[i] = -gain;
  }
  return out;
}

/**
 * The static curve of Giannoulis, Massberg and Reiss (JAES 2012): the reduction in dB for a
 * level in dB
 * @param {number} x
 * @param {{ threshold: number, ratio: number, knee: number }} compressor
 */
export function staticReduction(x, { threshold, ratio, knee }) {
  const over = x - threshold;
  if (2 * over < -knee) return 0;
  if (knee > 0 && 2 * Math.abs(over) <= knee) {
    return ((1 - 1 / ratio) * (over + knee / 2) ** 2) / (2 * knee);
  }
  return over - over / ratio;
}

/**
 * Feed-forward, log domain, linked: the static curve's reduction smoothed after it by a
 * branching one-pole (attack while it grows, release while it falls), then the makeup
 * @param {Stereo} signal
 * @param {{ threshold: number, ratio: number, knee: number, attack: number, release: number, makeup: number }} compressor
 * @param {number} rate
 * @returns {Processed}
 */
export function referenceCompressor({ left, right }, compressor, rate) {
  const out = processed(left.length);
  const [grows, falls] = [pole(compressor.attack, rate), pole(compressor.release, rate)];
  let smoothed = 0;
  for (let i = 0; i < left.length; i++) {
    const now = level(left, right, i);
    const wanted = now > 0 ? staticReduction(dbOf(now), compressor) : 0;
    const k = wanted > smoothed ? grows : falls;
    smoothed = k * smoothed + (1 - k) * wanted;
    const gain = gainOf(compressor.makeup - smoothed);
    out.left[i] = left[i] * gain;
    out.right[i] = right[i] * gain;
    out.reduction[i] = smoothed;
  }
  return out;
}

/** The de-esser's constants, as the module starts with them (dsp/src/dynamics.cpp) */
export const DEESSER_CONSTANTS = {
  levelMs: 20,
  thresholdDb: -12,
  slope: 1.5,
  attackMs: 0.5,
  releaseMs: 60,
  floorDb: -50
};

/**
 * A second-order Butterworth low- or high-pass (Audio EQ Cookbook, Q = 1/sqrt 2)
 * @param {'low' | 'high'} kind
 * @param {number} frequency
 * @param {number} rate
 */
export function butterworth(kind, frequency, rate) {
  const w = (2 * Math.PI * frequency) / rate;
  const alpha = Math.sin(w) / Math.SQRT2;
  const a0 = 1 + alpha;
  const sign = kind === 'low' ? -1 : 1;
  const b0 = (1 + sign * Math.cos(w)) / 2;
  return {
    b: [b0 / a0, (-2 * sign * b0) / a0, b0 / a0],
    a: [(-2 * Math.cos(w)) / a0, (1 - alpha) / a0]
  };
}

/**
 * One channel through a section, twice (fourth order), direct form I
 * @param {{ b: number[], a: number[] }} section
 * @param {Float64Array | Float32Array} input
 */
export function linkwitzRiley({ b, a }, input) {
  let signal = Float64Array.from(input);
  for (let pass = 0; pass < 2; pass++) {
    const out = new Float64Array(signal.length);
    let [x1, x2, y1, y2] = [0, 0, 0, 0];
    for (let i = 0; i < signal.length; i++) {
      out[i] = b[0] * signal[i] + b[1] * x1 + b[2] * x2 - a[0] * y1 - a[1] * y2;
      [x2, x1, y2, y1] = [x1, signal[i], y1, out[i]];
    }
    signal = out;
  }
  return signal;
}

/**
 * Split band at `frequency`: the high band turned down, up to `amount`, while its level is
 * within the threshold of the whole band's, above the floor
 * @param {Stereo} signal
 * @param {{ frequency: number, amount: number }} deesser
 * @param {number} rate
 * @returns {Processed}
 */
export function referenceDeesser({ left, right }, { frequency, amount }, rate) {
  const { levelMs, thresholdDb, slope, attackMs, releaseMs, floorDb } = DEESSER_CONSTANTS;
  const low = butterworth('low', frequency, rate);
  const high = butterworth('high', frequency, rate);
  const bands = [left, right].map(channel => ({
    low: linkwitzRiley(low, channel),
    high: linkwitzRiley(high, channel)
  }));
  const out = processed(left.length);
  const decay = pole(levelMs, rate);
  const [grows, falls] = [pole(attackMs, rate), pole(releaseMs, rate)];
  let [highLevel, fullLevel, smoothed] = [0, 0, 0];
  for (let i = 0; i < left.length; i++) {
    const h = Math.max(Math.abs(bands[0].high[i]), Math.abs(bands[1].high[i]));
    highLevel = Math.max(h, highLevel * decay);
    fullLevel = Math.max(level(left, right, i), fullLevel * decay);
    const relative = dbOf(highLevel / fullLevel);
    const wanted =
      dbOf(fullLevel) >= floorDb && relative > thresholdDb
        ? Math.min(amount, (relative - thresholdDb) * slope)
        : 0;
    const k = wanted > smoothed ? grows : falls;
    smoothed = k * smoothed + (1 - k) * wanted;
    const gain = gainOf(-smoothed);
    out.left[i] = bands[0].low[i] + gain * bands[0].high[i];
    out.right[i] = bands[1].low[i] + gain * bands[1].high[i];
    out.reduction[i] = smoothed;
  }
  return out;
}
