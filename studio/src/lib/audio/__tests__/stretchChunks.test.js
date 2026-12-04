import { describe, it, expect } from 'vitest';
import { joinChunks, planChunks } from '../stretchChunks';

/** A slow sine: a crossfade between two copies of it stays on it */
const sine = length => Float32Array.from({ length }, (_, i) => Math.sin(i / 50));

/** What a stretch at `factor` gives for frames [start, end): the input read at k / factor */
const stretchOf = (input, { start, end }, factor) => {
  const out = new Float32Array(Math.round((end - start) * factor));
  for (let k = 0; k < out.length; k++) {
    const at = start + k / factor;
    const below = Math.min(Math.floor(at), input.length - 1);
    const above = Math.min(below + 1, input.length - 1);
    out[k] = input[below] + (input[above] - input[below]) * (at - below);
  }
  return out;
};

const largestDifference = (a, b) =>
  a.reduce((most, value, i) => Math.max(most, Math.abs(value - b[i])), 0);

describe('planChunks', () => {
  it('covers the input, each piece sharing exactly the overlap with the one before', () => {
    const plan = planChunks(1_000_003, 6, 24000);

    expect(plan[0].start).toBe(0);
    expect(plan.at(-1).end).toBe(1_000_003);
    for (let i = 1; i < plan.length; i++) {
      expect(plan[i - 1].end - plan[i].start).toBe(24000);
    }
  });
});

describe('joinChunks', () => {
  it('gives the input back when nothing is stretched', () => {
    const input = sine(600_000);
    const plan = planChunks(input.length, 6, 24000);
    const pieces = plan.map(({ start, end }) => input.slice(start, end));

    const joined = joinChunks(pieces, plan, 1, input.length);

    expect(joined.length).toBe(input.length);
    expect(largestDifference(joined, input)).toBeLessThan(1e-6);
  });

  it('joins stretched pieces into the whole stretched once: its length, nothing played twice', () => {
    const input = sine(11_295_360);
    const factor = 1 / 1.24;
    const plan = planChunks(input.length, 6, 24000);
    const pieces = plan.map(range => stretchOf(input, range, factor));

    const joined = joinChunks(pieces, plan, factor, input.length);
    const whole = stretchOf(input, { start: 0, end: input.length }, factor);

    expect(joined.length).toBe(Math.round(input.length * factor));
    // Each piece lands on a whole frame, within half a frame of its exact place: on this sine at
    // most 0.01. A piece played twice, or a gap, would be off by the sine's whole range.
    expect(largestDifference(joined, whole)).toBeLessThan(0.011);
  });

  it('cuts a piece longer than its share, and ends a shorter one in silence', () => {
    const plan = [
      { start: 0, end: 10 },
      { start: 6, end: 20 }
    ];
    const joined = joinChunks(
      [new Float32Array(15).fill(1), new Float32Array(10).fill(1)],
      plan,
      1,
      20
    );

    expect(joined.length).toBe(20);
    expect(Array.from(joined.subarray(0, 16)).every(value => Math.abs(value - 1) < 1e-6)).toBe(
      true
    );
    expect(Array.from(joined.subarray(16))).toEqual([0, 0, 0, 0]);
  });
});
