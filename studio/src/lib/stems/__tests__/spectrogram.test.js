import { describe, it, expect } from 'vitest';
import { BINS, FFT_SIZE, HOP, frameCount, istftPair, stftPair } from '../spectrogram';

const random = length => Float32Array.from({ length }, () => Math.random() * 2 - 1);

const planesOf = frames => [0, 1, 2, 3].map(index => index * BINS * frames);

/** One frame's spectrum by direct DFT, with torch's center reflect padding and 1/64 scale. */
function directFrame(signal, frame, bin) {
  let real = 0;
  let imag = 0;
  for (let index = 0; index < FFT_SIZE; index++) {
    let position = frame * HOP - FFT_SIZE / 2 + index;
    if (position < 0) position = -position;
    if (position >= signal.length) position = 2 * (signal.length - 1) - position;
    const angle = (-2 * Math.PI * ((bin * index) % FFT_SIZE)) / FFT_SIZE;
    real += signal[position] * Math.cos(angle);
    imag += signal[position] * Math.sin(angle);
  }
  return [real / 64, imag / 64];
}

describe('spectrogram', () => {
  it('computes each channel of a pair as a direct DFT would', () => {
    const samples = 6 * HOP;
    const [first, second] = [random(samples), random(samples)];
    const frames = frameCount(samples);
    const planes = planesOf(frames);
    const spectrum = new Float32Array(4 * BINS * frames);
    stftPair(first, second, samples, spectrum, planes);

    for (const frame of [0, 3, frames - 1]) {
      for (const bin of [0, 1, 517, BINS - 1]) {
        const at = bin * frames + frame;
        const [realA, imagA] = directFrame(first, frame, bin);
        const [realB, imagB] = directFrame(second, frame, bin);
        expect(spectrum[planes[0] + at]).toBeCloseTo(realA, 4);
        expect(spectrum[planes[1] + at]).toBeCloseTo(imagA, 4);
        expect(spectrum[planes[2] + at]).toBeCloseTo(realB, 4);
        expect(spectrum[planes[3] + at]).toBeCloseTo(imagB, 4);
      }
    }
  });

  it('reconstructs both signals from their spectra', () => {
    const samples = 10 * HOP;
    const [first, second] = [random(samples), random(samples)];
    const frames = frameCount(samples);
    const planes = planesOf(frames);
    const spectrum = new Float32Array(4 * BINS * frames);
    stftPair(first, second, samples, spectrum, planes);

    const [backFirst, backSecond] = [new Float32Array(samples), new Float32Array(samples)];
    istftPair(spectrum, planes, frames, backFirst, backSecond, samples);
    for (let index = 0; index < samples; index++) {
      expect(Math.abs(backFirst[index] - first[index])).toBeLessThan(1e-5);
      expect(Math.abs(backSecond[index] - second[index])).toBeLessThan(1e-5);
    }
  });
});
