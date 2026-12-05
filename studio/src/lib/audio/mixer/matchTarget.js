// @ts-check

/**
 * Match target (ADR 018 §5b, ADR 022): the gain into Master's limiter that brings a range's
 * integrated loudness to a target. Loudness does not rise linearly through a limiter, so it is
 * found by measuring: measure, correct by the difference (divided by the slope the last two
 * measures show, once there are two), measure again.
 *
 * The limiter's reduction is the loudness it takes away: the range's loudness with the limiter
 * off, plus the gain, minus its loudness with the limiter on at that gain (LU; 0 while it never
 * acts).
 */

/** Close enough to the target, LU */
export const MATCH_TOLERANCE = 0.1;
/** Measures with the limiter on, at most */
export const MATCH_ITERATIONS = 6;
/** The most the limiter may take away, by default, LU */
export const MAX_REDUCTION = 6;
/** Gains closer than this are the same, dB */
const SAME_GAIN = 0.01;

/**
 * Why a target was not reached: `gain`, it needs more than the limiter's gain range; `reduction`,
 * more than the reduction allowed; `iterations`, not within the measures; `silent`, the range is
 * under the meter's gate
 * @typedef {'gain' | 'reduction' | 'iterations' | 'silent'} MatchShortfall
 *
 * A gain measured
 * @typedef {Object} MatchPoint
 * @property {number} gain - dB into the limiter
 * @property {number} loudness - integrated LUFS
 * @property {number} truePeak - dBTP
 * @property {number} reduction - LU the limiter takes away
 *
 * @typedef {MatchPoint & { reached: boolean, iterations: number, shortfall?: MatchShortfall }} MatchResult
 *   the gain that reached the target, or else the best within the reduction allowed;
 *   iterations: measures with the limiter on
 *
 * A range measured: with the limiter off (gain null), or on at a gain
 * @typedef {(gain: number | null) => Promise<{ integrated: number, truePeak: number }>} MeasureAt
 */

/**
 * @param {{ target: number, ceiling: number, gains: { min: number, max: number, current: number },
 *   maxReduction?: number, measure: MeasureAt }} options - target: LUFS; ceiling: the limiter's,
 *   dBTP; gains: its range and its gain now, dB
 * @returns {Promise<MatchResult>}
 */
export async function findGain({ target, ceiling, gains, maxReduction = MAX_REDUCTION, measure }) {
  const off = await measure(null);
  if (!Number.isFinite(off.integrated)) {
    return {
      gain: gains.current,
      loudness: off.integrated,
      truePeak: off.truePeak,
      reduction: 0,
      reached: false,
      iterations: 0,
      shortfall: 'silent'
    };
  }
  const clamp = (/** @type {number} */ gain) => Math.min(gains.max, Math.max(gains.min, gain));

  /** @type {MatchPoint[]} */
  const points = [];
  /** @type {MatchPoint | null} the highest gain within the reduction allowed and under the target */
  let below = null;
  /** @type {MatchPoint | null} the lowest gain over either */
  let above = null;
  /** @type {MatchPoint | null} the lowest gain beyond the reduction allowed */
  let overReduced = null;
  let gain = clamp(target - off.integrated);

  for (let iteration = 1; iteration <= MATCH_ITERATIONS; iteration++) {
    const { integrated, truePeak } = await measure(gain);
    /** @type {MatchPoint} */
    const point = {
      gain,
      loudness: integrated,
      truePeak,
      reduction: off.integrated + gain - integrated
    };
    points.push(point);
    const allowed = point.reduction <= maxReduction;
    if (allowed && Math.abs(integrated - target) <= MATCH_TOLERANCE) {
      return { ...point, reached: true, iterations: iteration };
    }
    if (allowed && integrated < target) {
      if (!below || gain > below.gain) below = point;
    } else if (!above || gain < above.gain) {
      above = point;
    }
    if (!allowed && (!overReduced || gain < overReduced.gain)) overReduced = point;

    // The target, by the slope of the last two measures (1 at first)
    const previous = points.at(-2);
    const slope =
      previous && Math.abs(previous.gain - gain) >= SAME_GAIN
        ? Math.min(1, Math.max(0.05, (integrated - previous.loudness) / (gain - previous.gain)))
        : 1;
    let next = gain + (target - integrated) / slope;
    // The most reduction allowed, along the line from the last gain within it (or, before one,
    // where the limiter starts: its ceiling over the true peak without it) to the lowest beyond
    if (overReduced) {
      const from = below ?? {
        gain: Math.min(ceiling - off.truePeak, overReduced.gain),
        reduction: 0
      };
      const share = (maxReduction - from.reduction) / (overReduced.reduction - from.reduction);
      next = Math.min(next, from.gain + share * (overReduced.gain - from.gain));
    }
    // Inside what is known, halfway when the estimate falls outside it
    if (below && above && !(next > below.gain && next < above.gain)) {
      next = (below.gain + above.gain) / 2;
    }
    next = clamp(next);
    if (Math.abs(next - gain) < SAME_GAIN) break;
    gain = next;
  }

  // Not reached: the closest to the target within the reduction allowed
  const allowed = points.filter(point => point.reduction <= maxReduction);
  const best = (allowed.length ? allowed : points).reduce((most, point) =>
    Math.abs(point.loudness - target) < Math.abs(most.loudness - target) ? point : most
  );
  /** @type {MatchShortfall} */
  const shortfall = overReduced
    ? 'reduction'
    : points.some(
          point =>
            (point.gain >= gains.max && point.loudness < target) ||
            (point.gain <= gains.min && point.loudness > target)
        )
      ? 'gain'
      : 'iterations';
  return { ...best, reached: false, iterations: points.length, shortfall };
}
