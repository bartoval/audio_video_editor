import { describe, expect, it } from 'vitest';
import { FFT_SIZE, createSpectrum } from '../spectrum.js';

const RATE = 48000;

/** FFT_SIZE samples of a sine at `hz` */
const sine = hz =>
  Float32Array.from({ length: FFT_SIZE }, (_, n) => Math.sin((2 * Math.PI * hz * n) / RATE));

describe('spectrum', () => {
  it('reads a sine loudest at its frequency, and far below it an octave away', () => {
    const spectrum = createSpectrum();
    const [at, below, above] = spectrum.read(sine(1000), [1000, 500, 2000], RATE);

    expect(at).toBeGreaterThan(below + 40);
    expect(at).toBeGreaterThan(above + 40);
  });

  it('smooths over readings, as an analyser does: a new tone reaches a fifth of its level', () => {
    const spectrum = createSpectrum();
    const [first] = spectrum.read(sine(1000), [1000], RATE);
    const [second] = spectrum.read(sine(1000), [1000], RATE);

    // 0.2 of the magnitude, then 0.36: in power, 20·log10(0.36 / 0.2)
    expect(second - first).toBeCloseTo(20 * Math.log10(0.36 / 0.2), 6);
  });
});
