// @ts-check

/**
 * Fades of a clip: how long the start rises from silence and the end falls to it, and with
 * which curve. The mixer computes each curve per sample, with these formulas (ADR 016).
 */

/** @typedef {'linear' | 'log' | 's'} FadeCurve */

/**
 * @typedef {Object} Fades
 * @property {number} fadeIn - seconds
 * @property {number} fadeOut - seconds
 * @property {FadeCurve} fadeInCurve
 * @property {FadeCurve} fadeOutCurve
 */

/** @type {FadeCurve[]} */
export const FADE_CURVES = ['linear', 'log', 's'];

/** @type {FadeCurve} */
export const DEFAULT_FADE_CURVE = 'log';

/** @type {Fades} */
export const NO_FADES = {
  fadeIn: 0,
  fadeOut: 0,
  fadeInCurve: DEFAULT_FADE_CURVE,
  fadeOutCurve: DEFAULT_FADE_CURVE
};

/**
 * Gain of a fade-in at progress t (0..1). A fade-out is the same curve run backwards.
 * log: constant power, natural to the ear; s: gentle at both ends.
 * @param {FadeCurve} curve
 * @param {number} t
 */
export function fadeGain(curve, t) {
  const p = Math.min(1, Math.max(0, t));

  if (curve === 'linear') return p;
  if (curve === 's') return 0.5 - 0.5 * Math.cos(Math.PI * p);

  return Math.sin((p * Math.PI) / 2);
}

/**
 * The fades a clip plays with edge fades: each side gets at least `edge` seconds, an equal-power
 * fade where its own is shorter; a clip shorter than two edges gets half its length on each side.
 * The edges never give way: when the fades would overlap, the longer one is shortened.
 * @param {Fades} fades
 * @param {number} duration - clip seconds
 * @param {number} edge - seconds; 0: edge fades off
 * @returns {Fades}
 */
export function withEdgeFades(fades, duration, edge) {
  if (!edge) return fades;

  const length = Math.min(edge, Math.max(0, duration) / 2);
  const side = (/** @type {number} */ fade, /** @type {FadeCurve} */ curve) =>
    fade >= length ? { fade, curve } : { fade: length, curve: DEFAULT_FADE_CURVE };
  const fadeIn = side(fades.fadeIn, fades.fadeInCurve);
  const fadeOut = side(fades.fadeOut, fades.fadeOutCurve);
  const overflow = fadeIn.fade + fadeOut.fade - duration;

  if (overflow > 0) {
    if (fadeIn.fade >= fadeOut.fade) fadeIn.fade -= overflow;
    else fadeOut.fade -= overflow;
  }

  return {
    fadeIn: fadeIn.fade,
    fadeOut: fadeOut.fade,
    fadeInCurve: fadeIn.curve,
    fadeOutCurve: fadeOut.curve
  };
}

/**
 * Keep the fades inside the clip: together they cannot be longer than it
 * @param {Fades} fades
 * @param {number} duration - clip seconds
 * @returns {Fades}
 */
export function fitFades(fades, duration) {
  const length = Math.max(0, duration);
  const fadeIn = Math.min(Math.max(0, fades.fadeIn), length);
  const fadeOut = Math.min(Math.max(0, fades.fadeOut), length - fadeIn);

  return { ...fades, fadeIn, fadeOut };
}

/** A value this close to 0 counts as silence */
const SILENT = 0.05;

/**
 * Fades read from the volume data of the old envelope editor: a first curve rising from
 * silence is the fade-in, a last one falling to it the fade-out. Points in between, which
 * fades cannot express, are dropped.
 * @param {Array<{ startTime?: number, durationTime?: number, data?: { times?: ArrayLike<number>, values?: ArrayLike<number> } }> | undefined} volumeValues
 * @param {number} duration - clip seconds
 * @returns {Fades}
 */
export function fadesFromVolumeData(volumeValues, duration) {
  // Values saved as JSON lose the typed array: { 0: v, 1: v, ... }, as many as the times
  const curves = (volumeValues || [])
    .map(curve => ({
      ...curve,
      data: {
        values: Array.from(
          { length: curve?.data?.times?.length ?? curve?.data?.values?.length ?? 0 },
          (_, i) => Number(curve.data.values?.[i] ?? 0)
        )
      }
    }))
    .filter(curve => curve.data.values.length);

  if (!curves.length) {
    return { ...NO_FADES };
  }

  const first = curves[0];
  const last = curves[curves.length - 1];
  const firstValues = first.data.values;
  const lastValues = last.data.values;
  const firstStart = first.startTime ?? 0;
  const lastEnd = (last.startTime ?? 0) + (last.durationTime ?? 0);

  const fadeIn =
    firstStart <= 0.01 && firstValues[0] <= SILENT && firstValues[firstValues.length - 1] > SILENT
      ? (first.durationTime ?? 0)
      : 0;
  const fadeOut =
    lastEnd >= duration - 0.05 &&
    lastValues[lastValues.length - 1] <= SILENT &&
    lastValues[0] > SILENT &&
    last !== (fadeIn > 0 ? first : null)
      ? (last.durationTime ?? 0)
      : 0;

  return fitFades({ ...NO_FADES, fadeIn, fadeOut }, duration);
}
