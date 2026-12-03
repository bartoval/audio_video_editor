import { describe, it, expect } from 'vitest';
import { fadeGain, fadesFromVolumeData, fadesToVolumeData, fitFades, NO_FADES } from '../fades';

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
