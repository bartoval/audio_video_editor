// @ts-check

/**
 * A volume in decibels, as a fader shows it (a clip's, a bus's). The project keeps a linear gain
 * from 0 (silent) to its limit (LIMITS.MAX_GAIN, +12 dB): a fader goes from silence up there.
 */
import { LIMITS } from '../../project/model';
import { formatDb, roundTenth } from '../utils/format';

/** The fader's bottom, dB: silence */
export const VOLUME_FLOOR = -60;

/** The fader's top, dB: the project's limit */
export const VOLUME_CEILING = Math.round(20 * Math.log10(LIMITS.MAX_GAIN) * 100) / 100;

/** Master's top, dB: after its limiter it only turns down (ADR 028) */
export const MASTER_CEILING = 0;

/**
 * Decimals the project keeps of a gain: enough for every tenth of a decibel to come back as
 * set, down to the fader's bottom
 */
const GAIN_SCALE = 1e6;

/**
 * A gain on the fader: tenths of a decibel, the bottom for silence
 * @param {number} gain - linear, 0 to LIMITS.MAX_GAIN
 */
export const gainToDb = gain =>
  gain <= 0 ? VOLUME_FLOOR : Math.max(VOLUME_FLOOR, roundTenth(20 * Math.log10(gain)));

/**
 * The fader's decibels as the project's gain: silence at the bottom
 * @param {number} db
 */
export const dbToGain = db =>
  db <= VOLUME_FLOOR
    ? 0
    : Math.min(LIMITS.MAX_GAIN, Math.round(10 ** (db / 20) * GAIN_SCALE) / GAIN_SCALE);

/**
 * Decibels as shown: "0.0 dB", "−6.5 dB", "−∞ dB" at the bottom
 * @param {number} db
 */
export const formatVolume = db => (db <= VOLUME_FLOOR ? '−∞ dB' : formatDb(db));

/**
 * A typed volume: decibels, "−∞" for silence (as the fader shows it); NaN when it is neither
 * @param {string} text
 */
export const parseVolume = text => {
  const value = parseFloat(text.trim().replace(',', '.').replace('−', '-'));
  return Number.isFinite(value) ? value : text.includes('∞') ? VOLUME_FLOOR : NaN;
};
