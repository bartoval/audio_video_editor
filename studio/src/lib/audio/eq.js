// @ts-check

/**
 * A clip's EQ (ADR 014): its bands as filter sections, and its curve computed with the Audio EQ
 * Cookbook's formulas (as Web Audio specifies them, and as the WASM mixer's module computes its
 * filters), so the curve is drawn without an audio context.
 */

/**
 * @typedef {import('../../project/eq').Eq} Eq
 * @typedef {import('../../project/eq').EqBand} EqBand
 */

/**
 * One biquad filter of a band: a cut steeper than 12 dB per octave is several
 * @typedef {Pick<EqBand, 'type' | 'frequency' | 'gain' | 'q'>} Section
 */

/** Q of a cut without resonance (Butterworth, 12 dB per octave) */
const BUTTERWORTH_Q = Math.SQRT1_2;

/**
 * The Qs of a Butterworth cut of this many filters, lowest first: together flat, -3 dB at
 * the frequency
 * @param {number} count
 */
const butterworthQs = count =>
  Array.from(
    { length: count },
    (_, k) => 1 / (2 * Math.cos(((2 * k + 1) * Math.PI) / (4 * count)))
  ).sort((a, b) => a - b);

/**
 * The filters of a band. A cut has one per 12 dB per octave, Butterworth, with the band's
 * resonance on the sharpest; other bands are one filter.
 * @param {EqBand} band
 * @returns {Section[]}
 */
export const bandSections = band => {
  const { type, frequency, gain, q } = band;
  if (type !== 'highpass' && type !== 'lowpass') return [{ type, frequency, gain, q }];

  const qs = butterworthQs((band.slope ?? 12) / 12);
  const resonance = q / BUTTERWORTH_Q;

  return qs.map((sectionQ, index) => ({
    type,
    frequency,
    gain,
    q: index === qs.length - 1 ? sectionQ * resonance : sectionQ
  }));
};

/**
 * A band that changes nothing: a peak or a shelf at 0 dB
 * @param {EqBand} band
 */
const isFlat = band =>
  (band.type === 'peaking' || band.type === 'lowshelf' || band.type === 'highshelf') &&
  band.gain === 0;

/** The filters that shape the sound, in order: none while the EQ is bypassed, none for a flat band */
const activeSections = (/** @type {Eq | null | undefined} */ eq) =>
  eq?.on ? eq.bands.filter(band => band.on && !isFlat(band)).flatMap(bandSections) : [];

/**
 * The node's Q for a filter: cuts take it in dB in Web Audio, peaks as a ratio
 * @param {Section} section
 */
const nodeQ = section =>
  section.type === 'highpass' || section.type === 'lowpass'
    ? 20 * Math.log10(section.q)
    : section.q;

/**
 * Biquad coefficients of a filter at a sample rate (Audio EQ Cookbook, Web Audio's formulas)
 * @param {Section} band
 * @param {number} sampleRate
 * @returns {[number, number, number, number, number, number]} b0, b1, b2, a0, a1, a2
 */
function coefficients(band, sampleRate) {
  const w0 = (2 * Math.PI * Math.min(band.frequency, sampleRate / 2)) / sampleRate;
  const cos = Math.cos(w0);
  const sin = Math.sin(w0);
  const A = 10 ** (band.gain / 40);

  switch (band.type) {
    case 'lowpass':
    case 'highpass': {
      // Web Audio's alpha for cuts: Q in dB
      const alpha = sin / (2 * 10 ** (nodeQ(band) / 20));
      const b = band.type === 'lowpass' ? (1 - cos) / 2 : (1 + cos) / 2;
      const b1 = band.type === 'lowpass' ? 1 - cos : -(1 + cos);
      return [b, b1, b, 1 + alpha, -2 * cos, 1 - alpha];
    }
    case 'notch': {
      const alpha = sin / (2 * band.q);
      return [1, -2 * cos, 1, 1 + alpha, -2 * cos, 1 - alpha];
    }
    case 'peaking': {
      const alpha = sin / (2 * band.q);
      return [1 + alpha * A, -2 * cos, 1 - alpha * A, 1 + alpha / A, -2 * cos, 1 - alpha / A];
    }
    default: {
      // Shelves: slope 1
      const twoRootAAlpha = 2 * Math.sqrt(A) * (sin / 2) * Math.SQRT2;
      const sign = band.type === 'lowshelf' ? 1 : -1;
      return [
        A * (A + 1 - sign * (A - 1) * cos + twoRootAAlpha),
        sign * 2 * A * (A - 1 - sign * (A + 1) * cos),
        A * (A + 1 - sign * (A - 1) * cos - twoRootAAlpha),
        A + 1 + sign * (A - 1) * cos + twoRootAAlpha,
        -sign * 2 * (A - 1 + sign * (A + 1) * cos),
        A + 1 + sign * (A - 1) * cos - twoRootAAlpha
      ];
    }
  }
}

/**
 * How much one filter changes each frequency, in dB
 * @param {Section} section
 * @param {number[]} frequencies - Hz
 * @param {number} sampleRate
 * @returns {number[]}
 */
function sectionResponse(section, frequencies, sampleRate) {
  const [b0, b1, b2, a0, a1, a2] = coefficients(section, sampleRate);

  return frequencies.map(frequency => {
    const w = (2 * Math.PI * frequency) / sampleRate;
    const [cos1, sin1, cos2, sin2] = [Math.cos(w), Math.sin(w), Math.cos(2 * w), Math.sin(2 * w)];
    const numerator = (b0 + b1 * cos1 + b2 * cos2) ** 2 + (b1 * sin1 + b2 * sin2) ** 2;
    const denominator = (a0 + a1 * cos1 + a2 * cos2) ** 2 + (a1 * sin1 + a2 * sin2) ** 2;

    return 10 * Math.log10(numerator / denominator);
  });
}

/**
 * Adds the responses of filters, in dB
 * @param {Section[]} sections
 * @param {number[]} frequencies
 * @param {number} sampleRate
 */
const sumResponses = (sections, frequencies, sampleRate) => {
  const total = frequencies.map(() => 0);

  for (const section of sections) {
    sectionResponse(section, frequencies, sampleRate).forEach((db, i) => (total[i] += db));
  }

  return total;
};

/**
 * How much one band changes each frequency, in dB: all its filters
 * @param {EqBand} band
 * @param {number[]} frequencies - Hz
 * @param {number} sampleRate
 * @returns {number[]}
 */
export const bandResponse = (band, frequencies, sampleRate) =>
  sumResponses(bandSections(band), frequencies, sampleRate);

/**
 * How much the whole EQ changes each frequency, in dB: its bands that are on, added up
 * @param {Eq | null | undefined} eq
 * @param {number[]} frequencies - Hz
 * @param {number} [sampleRate]
 * @returns {number[]}
 */
export const eqResponse = (eq, frequencies, sampleRate = 48000) =>
  sumResponses(activeSections(eq), frequencies, sampleRate);
