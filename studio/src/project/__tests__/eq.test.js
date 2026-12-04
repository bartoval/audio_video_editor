import { describe, it, expect } from 'vitest';
import { cleanEq, createBand, createEq, hasGain, hasQ, invalidEq } from '../eq';

describe('eq', () => {
  it('starts flat: a shelf at each end, two peaks between', () => {
    const eq = createEq();

    expect(invalidEq(eq)).toBeNull();
    expect(eq.bands.map(band => band.type)).toEqual([
      'lowshelf',
      'peaking',
      'peaking',
      'highshelf'
    ]);
    expect(eq.bands.every(band => band.gain === 0 && band.on)).toBe(true);
  });

  it('adds a band as a flat peak where it is asked for', () => {
    expect(createBand(1200, 3)).toEqual({
      type: 'peaking',
      frequency: 1200,
      gain: 3,
      q: 1,
      on: true
    });
  });

  it('knows which bands have a gain and which a width', () => {
    expect(['lowshelf', 'peaking', 'highshelf'].every(hasGain)).toBe(true);
    expect(['highpass', 'lowpass', 'notch'].some(hasGain)).toBe(false);
    expect(['highpass', 'peaking', 'notch', 'lowpass'].every(hasQ)).toBe(true);
    expect(['lowshelf', 'highshelf'].some(hasQ)).toBe(false);
  });

  it('says what is wrong with an EQ it cannot play', () => {
    const [band] = createEq().bands;

    expect(invalidEq(null)).toMatch(/object/);
    expect(invalidEq({ on: 'yes', bands: [band] })).toMatch(/eq.on/);
    expect(invalidEq({ on: true, bands: [] })).toMatch(/1 to 8 bands/);
    expect(invalidEq({ on: true, bands: [{ ...band, type: 'bandpass' }] })).toMatch(/band 1: type/);
    expect(invalidEq({ on: true, bands: [band, { ...band, gain: 30 }] })).toMatch(
      /band 2: gain must be -24 to 24 dB/
    );
    expect(invalidEq({ on: true, bands: [{ ...band, q: 0 }] })).toMatch(/band 1: q/);
    expect(invalidEq({ on: true, bands: [{ ...band, slope: 36 }] })).toMatch(
      /band 1: slope must be 12, 24, 48 dB per octave/
    );
  });

  it('keeps only its own fields, and a slope only on a cut', () => {
    const eq = createEq();
    const cut = { type: 'highpass', frequency: 80, gain: 0, q: 0.71, on: true, slope: 24 };
    const extra = {
      ...eq,
      label: 'x',
      bands: [{ ...eq.bands[0], dragging: true, slope: 24 }, cut]
    };

    expect(cleanEq(extra)).toEqual({ on: true, bands: [eq.bands[0], cut] });
  });
});
