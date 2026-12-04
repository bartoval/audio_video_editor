/**
 * Signal measures for the audio tests: a power spectrum (radix-2 FFT, Blackman–Harris window),
 * the power around a frequency, and the frequency response of an impulse response.
 */

/** In-place complex FFT of a power-of-two length */
const fft = (re, im) => {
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
        const cos = Math.cos(angle * k);
        const sin = Math.sin(angle * k);
        const a = start + k;
        const b = a + size / 2;
        const tre = re[b] * cos - im[b] * sin;
        const tim = re[b] * sin + im[b] * cos;
        re[b] = re[a] - tre;
        im[b] = im[a] - tim;
        re[a] += tre;
        im[a] += tim;
      }
    }
  }
};

/**
 * Blackman–Harris windows' cosine terms: 4 terms leak below −92 dB, within 4 bins of a tone;
 * 7 terms below −180 dB, within 7 bins (for measures down to −120 dB and beyond)
 */
const WINDOWS = {
  4: [0.35875, 0.48829, 0.14128, 0.01168],
  7: [
    0.27105140069342, 0.43329793923448, 0.21812299954311, 0.06592544638803, 0.01081174209837,
    0.00077658482522, 0.00001388721735
  ]
};

/**
 * The power of each bin of `length` samples from `start`, windowed (Blackman–Harris)
 * @param {Float32Array} samples
 * @param {{ start?: number, length: number, terms?: 4 | 7 }} range - length a power of two
 * @returns {Float64Array} power per bin, 0 to length / 2
 */
export function powerSpectrum(samples, { start = 0, length, terms = 4 }) {
  const re = new Float64Array(length);
  const im = new Float64Array(length);
  for (let i = 0; i < length; i++) {
    const x = (2 * Math.PI * i) / (length - 1);
    const window = WINDOWS[terms].reduce(
      (sum, a, k) => sum + (k % 2 ? -a : a) * Math.cos(k * x),
      0
    );
    re[i] = samples[start + i] * window;
  }
  fft(re, im);
  return Float64Array.from({ length: length / 2 + 1 }, (_, bin) => re[bin] ** 2 + im[bin] ** 2);
}

/** The power within `width` bins of a frequency */
export const powerAround = (power, frequency, sampleRate, width = 6) => {
  const length = (power.length - 1) * 2;
  const center = Math.round((frequency * length) / sampleRate);
  let sum = 0;
  for (
    let bin = Math.max(0, center - width);
    bin <= Math.min(power.length - 1, center + width);
    bin++
  ) {
    sum += power[bin];
  }
  return sum;
};

/** Total power, without DC */
export const totalPower = power =>
  power.reduce((sum, value, bin) => (bin > 3 ? sum + value : sum), 0);

export const db = ratio => 10 * Math.log10(ratio);

/**
 * The gain of a filter at each frequency, in dB, from its impulse response (no window: the
 * response has decayed within `length`)
 * @param {Float32Array} samples
 * @param {{ start: number, length: number, frequencies: number[], sampleRate: number }} range
 */
export function responseDb(samples, { start, length, frequencies, sampleRate }) {
  const re = Float64Array.from({ length }, (_, i) => samples[start + i] ?? 0);
  const im = new Float64Array(length);
  fft(re, im);
  return frequencies.map(frequency => {
    // Between two bins: their magnitudes, interpolated
    const position = (frequency * length) / sampleRate;
    const bin = Math.floor(position);
    const magnitude = index => Math.hypot(re[index], im[index]);
    const value = magnitude(bin) + (magnitude(bin + 1) - magnitude(bin)) * (position - bin);
    return 20 * Math.log10(value);
  });
}
