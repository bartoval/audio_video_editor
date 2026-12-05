import { describe, it, expect } from 'vitest';
import { MATCH_ITERATIONS, MATCH_TOLERANCE, MAX_REDUCTION, findGain } from '../matchTarget';

const GAINS = { min: -12, max: 24, current: 0 };
const CEILING = -1;

/**
 * A song through a limiter, as loudness sees it: `loudness` LUFS and `truePeak` dBTP with the
 * limiter off; on, nothing taken until the gain lifts the peaks to the ceiling, then more and
 * more of each further dB (up to `squash` of it), as a limiter does to a song's peaks
 */
const song = ({ loudness, truePeak, squash = 0.7 }) => {
  const knee = CEILING - truePeak;
  const reduction = gain => (gain <= knee ? 0 : (squash * (gain - knee) ** 2) / (gain - knee + 3));
  const measured = [];
  /** @type {import('../matchTarget').MeasureAt} */
  const measure = async gain => {
    measured.push(gain);
    return gain === null
      ? { integrated: loudness, truePeak }
      : {
          integrated: loudness + gain - reduction(gain),
          truePeak: Math.min(truePeak + gain, CEILING)
        };
  };
  return { measure, measured, reduction };
};

const find = (target, model) =>
  findGain({ target, ceiling: CEILING, gains: GAINS, measure: model.measure });

describe('Match target', () => {
  it('lifts a quiet song to −14 through the limiter, within 0.1 LU', async () => {
    const model = song({ loudness: -24, truePeak: -8 });
    const result = await find(-14, model);

    expect(result.reached).toBe(true);
    expect(Math.abs(result.loudness + 14)).toBeLessThanOrEqual(MATCH_TOLERANCE);
    expect(result.reduction).toBeGreaterThan(1);
    expect(result.reduction).toBeLessThanOrEqual(MAX_REDUCTION);
    expect(result.truePeak).toBeLessThanOrEqual(CEILING);
    expect(result.iterations).toBeLessThanOrEqual(MATCH_ITERATIONS);
    // The limiter off first, then on at each gain tried
    expect(model.measured[0]).toBeNull();
    expect(model.measured.length).toBe(result.iterations + 1);
    expect(result.gain).toBe(model.measured.at(-1));
  });

  it('turns a loud song down to −23 in one measure: nothing is limited', async () => {
    const result = await find(-23, song({ loudness: -12, truePeak: 0.5 }));

    expect(result).toMatchObject({
      reached: true,
      gain: -11,
      loudness: -23,
      reduction: 0,
      iterations: 1
    });
  });

  it("stops at the limiter's gain range, and says so", async () => {
    const down = await find(-30, song({ loudness: -12, truePeak: 0.5 }));
    expect(down).toMatchObject({ reached: false, shortfall: 'gain', gain: -12, loudness: -24 });

    const up = await find(-14, song({ loudness: -45, truePeak: -40, squash: 0 }));
    expect(up).toMatchObject({ reached: false, shortfall: 'gain', gain: 24, loudness: -21 });
  });

  it('stops a dynamic song at the reduction allowed, and gives what it reached within it', async () => {
    const model = song({ loudness: -30, truePeak: -1 });
    const result = await find(-14, model);

    expect(result).toMatchObject({ reached: false, shortfall: 'reduction' });
    expect(result.reduction).toBeLessThanOrEqual(MAX_REDUCTION);
    expect(result.reduction).toBeGreaterThan(MAX_REDUCTION - 1);
    expect(result.loudness).toBeLessThan(-14);
    expect(result.iterations).toBeLessThanOrEqual(MATCH_ITERATIONS);
  });

  it('takes a reduction allowed of its own', async () => {
    const result = await findGain({
      target: -14,
      ceiling: CEILING,
      gains: GAINS,
      maxReduction: 12,
      measure: song({ loudness: -24, truePeak: -1, squash: 0.5 }).measure
    });

    expect(result.reached).toBe(true);
    expect(result.reduction).toBeGreaterThan(MAX_REDUCTION);
  });

  it('measures nothing more for a silent range, and keeps the gain it has', async () => {
    const model = song({ loudness: -Infinity, truePeak: -Infinity });
    const result = await findGain({
      target: -14,
      ceiling: CEILING,
      gains: { ...GAINS, current: 3 },
      measure: model.measure
    });

    expect(result).toMatchObject({ reached: false, shortfall: 'silent', gain: 3, iterations: 0 });
    expect(model.measured).toEqual([null]);
  });
});
