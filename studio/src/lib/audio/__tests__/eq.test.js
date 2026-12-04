import { describe, it, expect } from 'vitest';
import { bandResponse, bandSections, eqResponse } from '../eq';
import { createEq } from '../../../project/eq';

const RATE = 48000;
const band = fields => ({ type: 'peaking', frequency: 1000, gain: 0, q: 1, on: true, ...fields });

describe('EQ curve', () => {
  it('lifts a peak by its gain at its frequency, and leaves far ones alone', () => {
    const [center, far] = bandResponse(band({ gain: 6 }), [1000, 20], RATE);

    expect(center).toBeCloseTo(6, 6);
    expect(Math.abs(far)).toBeLessThan(0.05);
  });

  it('moves a shelf by its gain on its side, by half at its frequency', () => {
    const [low, corner, high] = bandResponse(
      band({ type: 'lowshelf', frequency: 200, gain: -12 }),
      [20, 200, 15000],
      RATE
    );

    expect(low).toBeCloseTo(-12, 0);
    expect(corner).toBeCloseTo(-6, 1);
    expect(Math.abs(high)).toBeLessThan(0.05);
  });

  it('cuts 3 dB at the frequency of a cut without resonance', () => {
    const [pass, corner, stop] = bandResponse(
      band({ type: 'lowpass', frequency: 1000, q: Math.SQRT1_2 }),
      [50, 1000, 10000],
      RATE
    );

    expect(Math.abs(pass)).toBeLessThan(0.05);
    expect(corner).toBeCloseTo(-3.01, 1);
    expect(stop).toBeLessThan(-35);
  });

  it('makes a steeper cut of more filters, Butterworth: -3 dB at its frequency', () => {
    const cut = slope => band({ type: 'highpass', frequency: 1000, q: Math.SQRT1_2, slope });

    expect(bandSections(cut(12)).map(section => section.q.toFixed(3))).toEqual(['0.707']);
    expect(bandSections(cut(24)).map(section => section.q.toFixed(3))).toEqual(['0.541', '1.307']);
    expect(bandSections(cut(48)).map(section => section.q.toFixed(3))).toEqual([
      '0.510',
      '0.601',
      '0.900',
      '2.563'
    ]);

    for (const slope of [12, 24, 48]) {
      const [corner, octaveBelow, pass] = bandResponse(cut(slope), [1000, 500, 8000], RATE);
      expect(corner, `${slope} dB/oct at its frequency`).toBeCloseTo(-3.01, 1);
      // A slope reaches its full steepness an octave or so past the corner
      expect(octaveBelow, `${slope} dB/oct an octave below`).toBeLessThan(-slope + 6);
      expect(Math.abs(pass)).toBeLessThan(0.1);
    }
  });

  it('puts the resonance of a steep cut on its sharpest filter', () => {
    const [flat, resonant] = [Math.SQRT1_2, 2].map(q =>
      bandSections(band({ type: 'lowpass', q, slope: 24 }))
    );

    expect(resonant[0].q).toBe(flat[0].q);
    expect(resonant[1].q).toBeCloseTo((flat[1].q * 2) / Math.SQRT1_2, 6);
  });

  it('cuts a notch deep at its frequency, and leaves far ones alone', () => {
    const [center, far] = bandResponse(band({ type: 'notch', q: 4 }), [1000, 100], RATE);

    expect(center).toBeLessThan(-60);
    expect(Math.abs(far)).toBeLessThan(0.1);
  });

  it('adds up the bands that are on, and is flat when bypassed', () => {
    const eq = createEq();
    eq.bands[1] = { ...eq.bands[1], gain: 6 };
    eq.bands[2] = { ...eq.bands[2], gain: -6, on: false };

    expect(eqResponse(eq, [400])[0]).toBeCloseTo(6, 1);
    expect(eqResponse({ ...eq, on: false }, [400, 2500])).toEqual([0, 0]);
    expect(eqResponse(null, [400])).toEqual([0]);
  });
});
