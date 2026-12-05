import { describe, it, expect } from 'vitest';
import {
  VOLUME_CEILING,
  VOLUME_FLOOR,
  dbToGain,
  formatVolume,
  gainToDb,
  parseVolume
} from '../volume';
import { LIMITS } from '../../../project/model';

describe('volume', () => {
  it('shows the project gain in tenths of a decibel, silence at the bottom', () => {
    expect(gainToDb(1)).toBe(0);
    expect(gainToDb(0.5)).toBe(-6);
    expect(gainToDb(0.9)).toBe(-0.9);
    expect(gainToDb(0)).toBe(VOLUME_FLOOR);
    expect(gainToDb(0.0001)).toBe(VOLUME_FLOOR);
  });

  it("gives the project a gain from 0 to its limit, +12 dB: the fader's top", () => {
    expect(dbToGain(0)).toBe(1);
    expect(dbToGain(-6)).toBe(0.501187);
    expect(dbToGain(6)).toBe(1.995262);
    expect(dbToGain(VOLUME_FLOOR)).toBe(0);
    expect(VOLUME_CEILING).toBe(12);
    // Rounded to four decimals it would pass the limit: it stops there
    expect(dbToGain(VOLUME_CEILING)).toBe(LIMITS.MAX_GAIN);
    expect(gainToDb(LIMITS.MAX_GAIN)).toBe(12);
  });

  it('keeps every tenth of the fader as it was set, down to the quietest', () => {
    for (let tenths = VOLUME_FLOOR * 10 + 1; tenths <= VOLUME_CEILING * 10; tenths++) {
      const db = tenths / 10;
      expect(gainToDb(dbToGain(db))).toBe(db);
    }
  });

  it('reads as decibels', () => {
    expect(formatVolume(0)).toBe('0.0 dB');
    expect(formatVolume(-6.5)).toBe('−6.5 dB');
    expect(formatVolume(VOLUME_FLOOR)).toBe('−∞ dB');
  });

  it('reads a typed volume: decibels in either minus or decimal mark, "−∞" for silence', () => {
    expect(parseVolume('-6,5')).toBe(-6.5);
    expect(parseVolume('−12')).toBe(-12);
    expect(parseVolume('−∞')).toBe(VOLUME_FLOOR);
    expect(parseVolume('loud')).toBeNaN();
  });
});
