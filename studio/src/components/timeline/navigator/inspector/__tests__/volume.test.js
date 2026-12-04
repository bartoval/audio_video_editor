import { describe, it, expect } from 'vitest';
import { VOLUME_FLOOR, dbToGain, formatVolume, gainToDb } from '../volume';

describe('volume', () => {
  it('shows the project gain in half decibels, silence at the bottom', () => {
    expect(gainToDb(1)).toBe(0);
    expect(gainToDb(0.5)).toBe(-6);
    expect(gainToDb(0)).toBe(VOLUME_FLOOR);
    expect(gainToDb(0.0001)).toBe(VOLUME_FLOOR);
  });

  it('gives the project a gain from 0 to 1', () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBe(0.5012);
    expect(dbToGain(VOLUME_FLOOR)).toBe(0);
    expect(gainToDb(dbToGain(-12.5))).toBe(-12.5);
  });

  it('reads as decibels', () => {
    expect(formatVolume(0)).toBe('0.0 dB');
    expect(formatVolume(-6.5)).toBe('−6.5 dB');
    expect(formatVolume(VOLUME_FLOOR)).toBe('−∞ dB');
  });
});
