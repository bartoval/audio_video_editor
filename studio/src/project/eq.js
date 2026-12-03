// @ts-check

/**
 * EQ of a clip (ADR 014): filter bands in order, each one or more Web Audio BiquadFilterNodes
 * in playback and in the export. Plain data, saved with the project.
 */

/** @typedef {'highpass' | 'lowshelf' | 'peaking' | 'notch' | 'highshelf' | 'lowpass'} EqBandType */

/**
 * @typedef {Object} EqBand
 * @property {EqBandType} type
 * @property {number} frequency - Hz
 * @property {number} gain - dB (shelves and peaks)
 * @property {number} q - width (peaks, notches) or resonance (cuts)
 * @property {boolean} on
 * @property {EqSlope} [slope] - how steep a cut is, dB per octave (12 when absent)
 */

/** @typedef {12 | 24 | 48} EqSlope */

/**
 * @typedef {Object} Eq
 * @property {boolean} on - false = bypass
 * @property {EqBand[]} bands
 */

/** Steepness a cut can have, dB per octave: each 12 is one more filter */
/** @type {EqSlope[]} */
export const EQ_SLOPES = [12, 24, 48];

/** @type {EqBandType[]} */
export const EQ_BAND_TYPES = ['highpass', 'lowshelf', 'peaking', 'notch', 'highshelf', 'lowpass'];

export const EQ_LIMITS = {
  MIN_FREQUENCY: 20,
  MAX_FREQUENCY: 20000,
  MIN_GAIN: -24,
  MAX_GAIN: 24,
  MIN_Q: 0.1,
  MAX_Q: 18,
  MAX_BANDS: 8
};

/** Q of a cut with no resonance peak (Butterworth): a band made a cut takes it */
export const FLAT_CUT_Q = 0.71;

/** Whether a band of this type has a gain: shelves and peaks do, cuts and notches do not */
export const hasGain = (/** @type {EqBandType} */ type) =>
  type === 'lowshelf' || type === 'peaking' || type === 'highshelf';

/** Whether a band of this type is a cut: it has a slope */
export const isCut = (/** @type {EqBandType} */ type) => type === 'highpass' || type === 'lowpass';

/** Whether a band of this type has a width or resonance: all but shelves */
export const hasQ = (/** @type {EqBandType} */ type) => type !== 'lowshelf' && type !== 'highshelf';

/**
 * A band added where the user asks: a flat peak
 * @param {number} frequency - Hz
 * @param {number} [gain] - dB
 * @returns {EqBand}
 */
export const createBand = (frequency, gain = 0) => ({
  type: 'peaking',
  frequency,
  gain,
  q: 1,
  on: true
});

/**
 * A new EQ: a shelf at each end and two peaks between them, all flat. A cut, if needed, is a
 * band added and given that type.
 * @returns {Eq}
 */
export const createEq = () => ({
  on: true,
  bands: [
    { type: 'lowshelf', frequency: 100, gain: 0, q: 1, on: true },
    { type: 'peaking', frequency: 400, gain: 0, q: 1, on: true },
    { type: 'peaking', frequency: 2500, gain: 0, q: 1, on: true },
    { type: 'highshelf', frequency: 8000, gain: 0, q: 1, on: true }
  ]
});

/**
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 */
const within = (value, min, max) =>
  typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;

/**
 * Why a band cannot be used, or null
 * @param {any} band
 * @param {number} index
 * @returns {string | null}
 */
const invalidBand = (band, index) => {
  const name = `band ${index + 1}`;

  if (!band || typeof band !== 'object') return `${name} must be an object`;
  if (!EQ_BAND_TYPES.includes(band.type)) {
    return `${name}: type must be one of ${EQ_BAND_TYPES.join(', ')}`;
  }
  if (!within(band.frequency, EQ_LIMITS.MIN_FREQUENCY, EQ_LIMITS.MAX_FREQUENCY)) {
    return `${name}: frequency must be ${EQ_LIMITS.MIN_FREQUENCY} to ${EQ_LIMITS.MAX_FREQUENCY} Hz`;
  }
  if (!within(band.gain, EQ_LIMITS.MIN_GAIN, EQ_LIMITS.MAX_GAIN)) {
    return `${name}: gain must be ${EQ_LIMITS.MIN_GAIN} to ${EQ_LIMITS.MAX_GAIN} dB`;
  }
  if (!within(band.q, EQ_LIMITS.MIN_Q, EQ_LIMITS.MAX_Q)) {
    return `${name}: q must be ${EQ_LIMITS.MIN_Q} to ${EQ_LIMITS.MAX_Q}`;
  }

  if (band.slope !== undefined && !EQ_SLOPES.includes(band.slope)) {
    return `${name}: slope must be ${EQ_SLOPES.join(', ')} dB per octave`;
  }

  return typeof band.on === 'boolean' ? null : `${name}: on must be true or false`;
};

/**
 * Why an EQ cannot be used, or null
 * @param {any} eq
 * @returns {string | null}
 */
export const invalidEq = eq => {
  if (!eq || typeof eq !== 'object') return 'eq must be an object, or null to remove it';
  if (typeof eq.on !== 'boolean') return 'eq.on must be true or false';
  if (!Array.isArray(eq.bands) || eq.bands.length < 1 || eq.bands.length > EQ_LIMITS.MAX_BANDS) {
    return `eq.bands must hold 1 to ${EQ_LIMITS.MAX_BANDS} bands`;
  }

  for (const [index, band] of eq.bands.entries()) {
    const error = invalidBand(band, index);
    if (error) return error;
  }

  return null;
};

/**
 * The EQ as data the project keeps: only its own fields, so nothing else is saved with it
 * @param {Eq} eq
 * @returns {Eq}
 */
export const cleanEq = eq => ({
  on: eq.on,
  bands: eq.bands.map(({ type, frequency, gain, q, on, slope }) => ({
    type,
    frequency,
    gain,
    q,
    on,
    // Only a cut has a slope
    ...(isCut(type) && slope !== undefined && { slope })
  }))
});
