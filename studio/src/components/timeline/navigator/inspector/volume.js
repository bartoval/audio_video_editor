// @ts-check

/**
 * The clip's volume in decibels, as the Inspector shows it. The project keeps a linear gain
 * from 0 (silent) to its limit (LIMITS.MAX_GAIN, +12 dB): its fader goes from silence up there.
 */
import { LIMITS } from '../../../../project/model';
import { formatDb, roundTenth } from '../../../../lib/utils/format';

/** The fader's bottom, dB: silence */
export const VOLUME_FLOOR = -60;

/** The fader's top, dB: the project's limit */
export const VOLUME_CEILING = Math.round(20 * Math.log10(LIMITS.MAX_GAIN) * 100) / 100;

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
