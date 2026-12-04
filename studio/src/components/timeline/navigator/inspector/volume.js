// @ts-check

/**
 * The clip's volume in decibels, as the Inspector shows it. The project keeps a linear gain
 * from 0 (silent) to its limit (LIMITS.MAX_GAIN, +12 dB): its fader goes from silence up there.
 */
import { LIMITS } from '../../../../project/model';

/** The fader's bottom, dB: silence */
export const VOLUME_FLOOR = -60;

/** The fader's top, dB: the project's limit */
export const VOLUME_CEILING = Math.round(20 * Math.log10(LIMITS.MAX_GAIN) * 100) / 100;

/** The fader's step, dB */
export const VOLUME_STEP = 0.5;

/**
 * A gain on the fader: half decibels, the bottom for silence
 * @param {number} gain - linear, 0 to LIMITS.MAX_GAIN
 */
export const gainToDb = gain =>
  gain <= 0
    ? VOLUME_FLOOR
    : Math.max(VOLUME_FLOOR, Math.round((20 * Math.log10(gain)) / VOLUME_STEP) * VOLUME_STEP) || 0;

/**
 * The fader's decibels as the project's gain: silence at the bottom, four decimals
 * @param {number} db
 */
export const dbToGain = db =>
  db <= VOLUME_FLOOR ? 0 : Math.min(LIMITS.MAX_GAIN, Math.round(10 ** (db / 20) * 10000) / 10000);

/**
 * Decibels as shown: "0.0 dB", "−6.5 dB", "−∞ dB" at the bottom
 * @param {number} db
 */
export const formatVolume = db =>
  db <= VOLUME_FLOOR ? '−∞ dB' : `${(db || 0).toFixed(1).replace('-', '−')} dB`;
