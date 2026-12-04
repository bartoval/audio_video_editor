// @ts-check

/**
 * A clip's EQ in Web Audio (ADR 014): one BiquadFilterNode per band that is on, in order, and
 * its curve computed with the formulas those nodes use (Audio EQ Cookbook, as in the Web
 * Audio specification), so the curve is drawn without an audio context.
 */

/**
 * @typedef {import('../../project/eq').Eq} Eq
 * @typedef {import('../../project/eq').EqBand} EqBand
 */

/** How fast a live change reaches the sound, s: quick, without clicks */
const RAMP = 0.01;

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
 * @param {AudioParam} param
 * @param {number} value
 * @param {BaseAudioContext} context
 * @param {boolean} smooth
 */
const setParam = (param, value, context, smooth) => {
  if (smooth) param.setTargetAtTime(value, context.currentTime, RAMP);
  else param.value = value;
};

/** Spectrum resolution: 4096 samples, 2048 bins, about 12 Hz each at 48 kHz */
const FFT_SIZE = 4096;
/** An analyser not read for this long is let go: it costs the audio thread while it runs, ms */
const IDLE_ANALYSER_MS = 1000;
/** The spectrum at a frequency is the mean power of the bins within a sixth of an octave */
const SMOOTH_STEP = 2 ** (1 / 12);

/**
 * @typedef {Object} EqChain
 * @property {(eq: Eq | null | undefined, options?: { smooth?: boolean }) => void} set -
 *   follow an EQ; `smooth` ramps the change (playing), else it applies at once
 * @property {(band: EqBand | null) => void} listen - hear only the frequencies around a
 *   band, or everything again (null)
 * @property {(frequencies: number[]) => number[]} spectrum - the level of the sound leaving
 *   the EQ around each frequency (a sixth of an octave), dB
 * @property {() => void} disconnect
 */

/**
 * The EQ between two nodes: `from` goes on to `to` through a filter per section of the bands that
 * shape the sound, or straight when none does (the EQ off, absent or flat)
 * @param {BaseAudioContext} context
 * @param {AudioNode} from - its only outputs are the EQ's
 * @param {AudioNode} to
 * @returns {EqChain}
 */
export function createEqChain(context, from, to) {
  /** @type {BiquadFilterNode[]} */
  let filters = [];
  /** Types of the filters in the chain, in order: null before the first set() */
  /** @type {string | null} */
  let shape = null;
  /** The band heard alone, in place of the filters */
  /** @type {BiquadFilterNode | null} */
  let solo = null;
  /**
   * Reads what leaves the EQ, only while someone reads the spectrum; it takes no part in what
   * is heard
   * @type {AnalyserNode | null}
   */
  let analyser = null;
  /** The node the analyser hears: the last before `to` */
  /** @type {AudioNode | null} */
  let heard = null;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let idle;
  /** @type {Float32Array<ArrayBuffer> | null} */
  let bins = null;

  const last = () => solo ?? filters.at(-1) ?? from;

  const hear = () => {
    if (!analyser) return;
    heard = last();
    heard.connect(analyser);
  };

  const dropAnalyser = () => {
    clearTimeout(idle);
    if (!analyser) return;
    heard?.disconnect(analyser);
    analyser = null;
    heard = null;
  };

  /** The analyser, made on the first read; let go once nobody reads it for a while */
  const reading = () => {
    if (!analyser) {
      analyser = context.createAnalyser();
      analyser.fftSize = FFT_SIZE;
      hear();
    }
    clearTimeout(idle);
    idle = setTimeout(dropAnalyser, IDLE_ANALYSER_MS);
    return analyser;
  };

  /** from → filters → to, or from → solo → to */
  const wire = () => {
    from.disconnect();
    filters.forEach(filter => filter.disconnect());
    solo?.disconnect();
    const chain = solo ? [solo] : filters;
    [from, ...chain].forEach((node, index) => node.connect(chain[index] ?? to));
    hear();
  };

  /** One filter per section */
  const rebuild = (/** @type {Section[]} */ sections) => {
    filters.forEach(filter => filter.disconnect());
    filters = sections.map(section => {
      const filter = context.createBiquadFilter();
      filter.type = section.type;
      return filter;
    });
    wire();
  };

  wire();

  return {
    set(eq, { smooth = false } = {}) {
      const sections = activeSections(eq);
      const nextShape = sections.map(section => section.type).join();

      if (nextShape !== shape) {
        rebuild(sections);
        shape = nextShape;
        smooth = false;
      }

      sections.forEach((section, index) => {
        const filter = filters[index];
        setParam(filter.frequency, section.frequency, context, smooth);
        setParam(filter.gain, section.gain, context, smooth);
        setParam(filter.Q, nodeQ(section), context, smooth);
      });
    },
    listen(band) {
      if (band) {
        solo ??= context.createBiquadFilter();
        solo.type = 'bandpass';
        solo.frequency.value = band.frequency;
        // A shelf or a cut has no width: the octave or so around its corner
        solo.Q.value = band.type === 'peaking' || band.type === 'notch' ? band.q : 1;
      } else {
        solo?.disconnect();
        solo = null;
      }
      wire();
    },
    spectrum(frequencies) {
      const reader = reading();
      const levels = (bins ??= new Float32Array(reader.frequencyBinCount));
      reader.getFloatFrequencyData(levels);
      const perBin = context.sampleRate / FFT_SIZE;
      const top = levels.length - 1;

      return frequencies.map(hz => {
        // Low down a sixth of an octave is narrower than a bin: the nearest one
        const low = Math.min(top, Math.round(hz / SMOOTH_STEP / perBin));
        const high = Math.min(top, Math.max(low, Math.round((hz * SMOOTH_STEP) / perBin)));
        let power = 0;
        for (let i = low; i <= high; i++) power += 10 ** (levels[i] / 10);

        return 10 * Math.log10(power / (high - low + 1));
      });
    },
    disconnect() {
      dropAnalyser();
      from.disconnect();
      filters.forEach(filter => filter.disconnect());
      solo?.disconnect();
    }
  };
}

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
