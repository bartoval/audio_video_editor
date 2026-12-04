import { describe, it, expect } from 'vitest';
import {
  fadeGain,
  fadesFromVolumeData,
  fadesToVolumeData,
  fitFades,
  NO_FADES,
  withEdgeFades
} from '../fades';

describe('fadeGain', () => {
  it('rises from silence to full volume along each curve', () => {
    for (const curve of ['linear', 'log', 's']) {
      expect(fadeGain(curve, 0)).toBeCloseTo(0);
      expect(fadeGain(curve, 1)).toBeCloseTo(1);
    }

    // Halfway: log is already loud, s and linear are at half
    expect(fadeGain('linear', 0.5)).toBeCloseTo(0.5);
    expect(fadeGain('log', 0.5)).toBeCloseTo(Math.SQRT1_2);
    expect(fadeGain('s', 0.5)).toBeCloseTo(0.5);
    // s starts gently
    expect(fadeGain('s', 0.1)).toBeLessThan(fadeGain('linear', 0.1));
  });
});

describe('fadesToVolumeData', () => {
  it('has no curves without fades', () => {
    expect(fadesToVolumeData(NO_FADES, 10)).toEqual([]);
  });

  it('rises over the fade-in and falls over the fade-out, in clip seconds', () => {
    const curves = fadesToVolumeData(
      { fadeIn: 2, fadeOut: 1, fadeInCurve: 'linear', fadeOutCurve: 'linear' },
      10
    );

    expect(curves).toHaveLength(2);
    const [fadeIn, fadeOut] = curves;

    expect(fadeIn.startTime).toBe(0);
    expect(fadeIn.durationTime).toBe(2);
    expect(fadeIn.data.times[0]).toBe(0);
    expect(fadeIn.data.times.at(-1)).toBeCloseTo(2);
    expect(fadeIn.data.values[0]).toBeCloseTo(0);
    expect(fadeIn.data.values.at(-1)).toBeCloseTo(1);

    expect(fadeOut.startTime).toBe(9);
    expect(fadeOut.data.times.at(-1)).toBeCloseTo(10);
    expect(fadeOut.data.values[0]).toBeCloseTo(1);
    expect(fadeOut.data.values.at(-1)).toBeCloseTo(0);
  });

  it('keeps the fades inside the clip', () => {
    expect(fitFades({ ...NO_FADES, fadeIn: 8, fadeOut: 5 }, 10)).toMatchObject({
      fadeIn: 8,
      fadeOut: 2
    });
  });
});

describe('fadesFromVolumeData (old envelopes)', () => {
  it('reads back the fades it wrote', () => {
    const fades = { fadeIn: 1.5, fadeOut: 3, fadeInCurve: 'log', fadeOutCurve: 'log' };

    expect(fadesFromVolumeData(fadesToVolumeData(fades, 20), 20)).toMatchObject({
      fadeIn: 1.5,
      fadeOut: 3
    });
  });

  it('drops envelope points that are not fades', () => {
    const dip = {
      startTime: 5,
      durationTime: 2,
      data: { times: [5, 6, 7], values: Float32Array.from([1, 0.3, 1]) }
    };

    expect(fadesFromVolumeData([dip], 20)).toMatchObject({ fadeIn: 0, fadeOut: 0 });
    expect(fadesFromVolumeData(undefined, 20)).toMatchObject({ fadeIn: 0, fadeOut: 0 });
  });
});

describe('withEdgeFades', () => {
  const EDGE = 0.004;

  it('gives each edge whose fade is shorter an equal-power fade of the edge length', () => {
    expect(withEdgeFades(NO_FADES, 2, EDGE)).toEqual({
      fadeIn: EDGE,
      fadeOut: EDGE,
      fadeInCurve: 'log',
      fadeOutCurve: 'log'
    });

    const short = { ...NO_FADES, fadeIn: 0.002, fadeInCurve: 'linear' };
    expect(withEdgeFades(short, 2, EDGE)).toMatchObject({ fadeIn: EDGE, fadeInCurve: 'log' });
  });

  it('keeps a fade at least as long, with its curve', () => {
    const fades = { fadeIn: 0.5, fadeOut: 0.004, fadeInCurve: 's', fadeOutCurve: 'linear' };

    expect(withEdgeFades(fades, 2, EDGE)).toEqual(fades);
  });

  it('gives a clip shorter than two edges half its length on each side', () => {
    expect(withEdgeFades(NO_FADES, 0.006, EDGE)).toMatchObject({ fadeIn: 0.003, fadeOut: 0.003 });
  });

  it('keeps the edge when the fades would overlap: the longer fade gives way', () => {
    const fades = { ...NO_FADES, fadeIn: 1 };

    expect(withEdgeFades(fades, 1, EDGE)).toMatchObject({ fadeIn: 1 - EDGE, fadeOut: EDGE });
  });

  it('changes nothing when the edge fades are off', () => {
    expect(withEdgeFades(NO_FADES, 2, 0)).toEqual(NO_FADES);
  });
});

describe('a short fade', () => {
  it('has the shape of its curve: enough points even over a few milliseconds', () => {
    const [fadeIn] = fadesToVolumeData({ ...NO_FADES, fadeIn: 0.004, fadeInCurve: 'log' }, 1);

    expect(fadeIn.data.values.length).toBeGreaterThanOrEqual(16);
    expect(fadeIn.data.values[8]).toBeCloseTo(
      fadeGain('log', 8 / (fadeIn.data.values.length - 1)),
      6
    );
  });
});
