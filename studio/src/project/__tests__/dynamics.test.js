import { describe, it, expect } from 'vitest';
import {
  createCompressor,
  createDeesser,
  createGate,
  invalidCompressor,
  invalidDeesser,
  invalidGate
} from '../dynamics';

describe('dynamics slots', () => {
  it('start from the values ADR 017 gives, which are within their ranges', () => {
    expect(createGate()).toEqual({
      on: true,
      threshold: -45,
      depth: -20,
      attack: 1,
      hold: 50,
      release: 150
    });
    expect(createCompressor()).toEqual({
      on: true,
      threshold: -18,
      ratio: 3,
      attack: 10,
      release: 100,
      knee: 6,
      makeup: 0,
      place: 'afterEq'
    });
    expect(createDeesser()).toEqual({ on: true, frequency: 6500, amount: 6 });
    expect(invalidGate(createGate())).toBeNull();
    expect(invalidCompressor(createCompressor())).toBeNull();
    expect(invalidDeesser(createDeesser())).toBeNull();
  });

  it('take the ends of each range, and refuse what is past them or missing', () => {
    expect(invalidGate({ ...createGate(), attack: 0.05, release: 2000 })).toBeNull();
    expect(invalidCompressor({ ...createCompressor(), knee: 0, makeup: -12 })).toBeNull();
    expect(invalidDeesser({ ...createDeesser(), amount: 0 })).toBeNull();
    expect(
      invalidCompressor({ ...createCompressor(), threshold: -48, attack: 100, release: 1000 })
    ).toBeNull();
    expect(invalidCompressor({ ...createCompressor(), threshold: -49 })).toMatch(/-48 to 0 dB/);
    expect(invalidCompressor({ ...createCompressor(), attack: 101 })).toMatch(/0.1 to 100 ms/);
    expect(invalidCompressor({ ...createCompressor(), release: 1001 })).toMatch(/10 to 1000 ms/);
    expect(invalidDeesser({ ...createDeesser(), amount: 12.5 })).toMatch(/0 to 12 dB/);
    expect(invalidGate({ ...createGate(), attack: 0.04 })).toMatch(/gate.attack/);
    expect(invalidCompressor({ ...createCompressor(), makeup: undefined })).toMatch(/makeup/);
    expect(invalidDeesser({ ...createDeesser(), amount: Number.NaN })).toMatch(/amount/);
    expect(invalidGate('loud')).toMatch(/gate must be an object/);
  });
});
