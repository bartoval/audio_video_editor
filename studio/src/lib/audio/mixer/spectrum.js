// @ts-check

/**
 * The spectrum of a tapped voice (ADR 016): a small FFT on the main thread over the samples the
 * mixer leaves in its tap ring. Drawing is not bit-critical. It reads as an AnalyserNode does
 * (Blackman window, magnitudes smoothed over time, in dB), then averages a sixth of an octave
 * around each frequency in power, as lib/audio/eq.js's spectrum did.
 */

export const FFT_SIZE = 4096;
/** How much of the previous reading stays in a new one, as AnalyserNode's default */
const SMOOTHING = 0.8;
const SMOOTH_STEP = 2 ** (1 / 12);

/** The Blackman window AnalyserNode applies */
const WINDOW = Float64Array.from({ length: FFT_SIZE }, (_, n) => {
  const a = 0.16;
  const x = (2 * Math.PI * n) / FFT_SIZE;
  return (1 - a) / 2 - 0.5 * Math.cos(x) + (a / 2) * Math.cos(2 * x);
});

/**
 * In place, radix 2
 * @param {Float64Array} re
 * @param {Float64Array} im
 */
function fft(re, im) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let size = 2; size <= n; size <<= 1) {
    const angle = (-2 * Math.PI) / size;
    for (let start = 0; start < n; start += size) {
      for (let k = 0; k < size / 2; k++) {
        const wr = Math.cos(angle * k);
        const wi = Math.sin(angle * k);
        const a = start + k;
        const b = a + size / 2;
        const tr = re[b] * wr - im[b] * wi;
        const ti = re[b] * wi + im[b] * wr;
        re[b] = re[a] - tr;
        im[b] = im[a] - ti;
        re[a] += tr;
        im[a] += ti;
      }
    }
  }
}

/** A reader that keeps its smoothing between readings, as an analyser does */
export function createSpectrum() {
  const smoothed = new Float64Array(FFT_SIZE / 2);

  return {
    /**
     * The level around each frequency, dB
     * @param {Float32Array} samples - FFT_SIZE of them, oldest first
     * @param {number[]} frequencies
     * @param {number} sampleRate
     */
    read(samples, frequencies, sampleRate) {
      const re = new Float64Array(FFT_SIZE);
      const im = new Float64Array(FFT_SIZE);
      for (let i = 0; i < FFT_SIZE; i++) re[i] = samples[i] * WINDOW[i];
      fft(re, im);
      for (let k = 0; k < smoothed.length; k++) {
        const magnitude = Math.hypot(re[k], im[k]) / FFT_SIZE;
        smoothed[k] = SMOOTHING * smoothed[k] + (1 - SMOOTHING) * magnitude;
      }

      const perBin = sampleRate / FFT_SIZE;
      const top = smoothed.length - 1;
      return frequencies.map(hz => {
        // Low down a sixth of an octave is narrower than a bin: the nearest one
        const low = Math.min(top, Math.round(hz / SMOOTH_STEP / perBin));
        const high = Math.min(top, Math.max(low, Math.round((hz * SMOOTH_STEP) / perBin)));
        let power = 0;
        for (let i = low; i <= high; i++) power += smoothed[i] ** 2;
        return 10 * Math.log10(power / (high - low + 1) || 1e-30);
      });
    }
  };
}
