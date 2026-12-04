// @ts-check

/**
 * A loudness meter's readings in the units people read (ITU-R BS.1770-5, EBU Tech 3341 and 3342;
 * ADR 024): the module publishes energies and linear peaks (module.js, MeterReading), so that its
 * own math needs no logarithm; here they become LUFS, LU and dB.
 *
 * @typedef {Object} Loudness
 * @property {number} momentary - LUFS, the last 400 ms; -Infinity: silence
 * @property {number} shortTerm - LUFS, the last 3 s
 * @property {number} integrated - LUFS, gated, since the meter started
 * @property {number} momentaryMax - LUFS
 * @property {number} shortTermMax - LUFS
 * @property {number | null} range - LU, loudness range; null until 3 s were measured
 * @property {number} truePeak - dBTP
 * @property {number} samplePeak - dBFS
 * @property {number} seconds - measured since the meter started
 */

/** LUFS of an energy: the K-weighting's gain at 997 Hz taken back (-0.691) */
export const lufs = (/** @type {number} */ energy) =>
  energy > 0 ? -0.691 + 10 * Math.log10(energy) : -Infinity;

/** dB of a linear level */
export const decibels = (/** @type {number} */ linear) =>
  linear > 0 ? 20 * Math.log10(linear) : -Infinity;

/**
 * @param {import('./module.js').MeterReading} reading
 * @param {number} sampleRate
 * @returns {Loudness}
 */
export const loudnessOf = (reading, sampleRate) => ({
  momentary: lufs(reading.momentary),
  shortTerm: lufs(reading.shortTerm),
  integrated: lufs(reading.integrated),
  momentaryMax: lufs(reading.momentaryMax),
  shortTermMax: lufs(reading.shortTermMax),
  range:
    reading.rangeLow > 0 && reading.rangeHigh > 0
      ? 10 * Math.log10(reading.rangeHigh / reading.rangeLow)
      : null,
  truePeak: decibels(reading.truePeak),
  samplePeak: decibels(reading.samplePeak),
  seconds: reading.frames / sampleRate
});
