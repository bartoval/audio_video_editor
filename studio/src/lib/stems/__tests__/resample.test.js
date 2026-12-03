import { describe, it, expect } from 'vitest';
import { createResampler, resamplingPractical } from '../resample';

const sine = (length, rate, frequency, phase = 0) =>
  Float32Array.from({ length }, (_, index) =>
    Math.sin((2 * Math.PI * frequency * index) / rate + phase)
  );

describe('resample', () => {
  it('follows julius for lengths and practical rates', () => {
    expect(createResampler(48000, 44100).outputLength(48000)).toBe(44100);
    expect(createResampler(44100, 48000).outputLength(44100)).toBe(48000);
    expect(createResampler(44100, 48000).outputLength(1000)).toBe(1088); // floor(1088.4)
    expect(resamplingPractical(48000, 44100)).toBe(true);
    expect(resamplingPractical(22050, 44100)).toBe(true);
    expect(resamplingPractical(44056, 44100)).toBe(false);
  });

  it('keeps a constant signal constant, edges included', () => {
    const output = createResampler(48000, 44100).run(new Float32Array(9600).fill(0.25));
    expect(output).toHaveLength(8820);
    for (const value of output) expect(value).toBeCloseTo(0.25, 6);
  });

  it('converts a sine to the same sine at the new rate, away from the edges', () => {
    const output = createResampler(44100, 48000).run(sine(44100, 44100, 1000));
    const expected = sine(output.length, 48000, 1000);
    let largest = 0;
    for (let index = 200; index < output.length - 200; index++) {
      largest = Math.max(largest, Math.abs(output[index] - expected[index]));
    }
    expect(largest).toBeLessThan(1e-3);
  });

  it('gives the same output in pieces as in one go', () => {
    const signal = Float32Array.from({ length: 20011 }, () => Math.random() - 0.5);
    const resampler = createResampler(44100, 48000);
    const whole = resampler.run(signal);

    const stream = resampler.stream(signal.length);
    const parts = [];
    for (let start = 0; start < signal.length;) {
      const size = 1 + Math.floor(Math.random() * 3000);
      parts.push(stream.push(signal.subarray(start, start + size)));
      start += size;
    }
    const joined = new Float32Array(parts.reduce((sum, part) => sum + part.length, 0));
    let at = 0;
    for (const part of parts) {
      joined.set(part, at);
      at += part.length;
    }
    expect(joined).toEqual(whole);
  });

  it('passes a signal through when the rates are equal', () => {
    const signal = Float32Array.from([0.1, 0.2, 0.3]);
    expect(Array.from(createResampler(44100, 44100).run(signal))).toEqual(Array.from(signal));
  });
});
