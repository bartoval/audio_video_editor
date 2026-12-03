// @ts-check
/**
 * STFT and iSTFT exactly as SCNet calls torch.stft / torch.istft (steammeros spectrogram.cpp):
 * n_fft 4096, hop 1024, rectangular window, center with reflect padding, normalized (1/64 both
 * ways). Spectra are [bin][frame] planes. Two real signals share one complex FFT.
 */

export const FFT_SIZE = 4096;
export const HOP = 1024;
export const BINS = FFT_SIZE / 2 + 1;
const PAD = FFT_SIZE / 2;
const SCALE = 1 / 64;
const LOG2 = 12;

const reversed = new Uint32Array(FFT_SIZE);
for (let index = 0; index < FFT_SIZE; index++) {
  let bits = 0;
  for (let bit = 0; bit < LOG2; bit++) bits |= ((index >> bit) & 1) << (LOG2 - 1 - bit);
  reversed[index] = bits;
}
const cosines = new Float64Array(FFT_SIZE / 2);
const sines = new Float64Array(FFT_SIZE / 2);
for (let index = 0; index < FFT_SIZE / 2; index++) {
  cosines[index] = Math.cos((2 * Math.PI * index) / FFT_SIZE);
  sines[index] = Math.sin((2 * Math.PI * index) / FFT_SIZE);
}

/**
 * In-place complex FFT of size 4096, unscaled. `sign` -1 is forward (e^-i), +1 inverse.
 * @param {Float64Array} real
 * @param {Float64Array} imag
 * @param {number} sign
 */
function fft(real, imag, sign) {
  for (let index = 0; index < FFT_SIZE; index++) {
    const other = reversed[index];
    if (other > index) {
      let swap = real[index];
      real[index] = real[other];
      real[other] = swap;
      swap = imag[index];
      imag[index] = imag[other];
      imag[other] = swap;
    }
  }
  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const step = FFT_SIZE / size;
    for (let start = 0; start < FFT_SIZE; start += size) {
      for (let offset = 0; offset < half; offset++) {
        const twiddleReal = cosines[offset * step];
        const twiddleImag = sign * sines[offset * step];
        const top = start + offset;
        const bottom = top + half;
        const productReal = real[bottom] * twiddleReal - imag[bottom] * twiddleImag;
        const productImag = real[bottom] * twiddleImag + imag[bottom] * twiddleReal;
        real[bottom] = real[top] - productReal;
        imag[bottom] = imag[top] - productImag;
        real[top] += productReal;
        imag[top] += productImag;
      }
    }
  }
}

/** @param {number} samples */
export const frameCount = samples => Math.floor(samples / HOP) + 1;

/** torch "reflect" padding: index -1 maps to 1, n to n - 2. @param {number} index @param {number} length */
const reflect = (index, length) =>
  index < 0 ? -index : index >= length ? 2 * (length - 1) - index : index;

/**
 * Spectra of two channels of `samples` each (more than 2048), written to `out` at the given
 * plane offsets: [first re, first im, second re, second im], each BINS * frames.
 * @param {Float32Array} first
 * @param {Float32Array} second
 * @param {number} samples
 * @param {Float32Array} out
 * @param {number[]} planes offsets of the four planes in `out`
 */
export function stftPair(first, second, samples, out, planes) {
  const frames = frameCount(samples);
  const real = new Float64Array(FFT_SIZE);
  const imag = new Float64Array(FFT_SIZE);
  for (let frame = 0; frame < frames; frame++) {
    const start = frame * HOP - PAD;
    for (let index = 0; index < FFT_SIZE; index++) {
      const source = reflect(start + index, samples);
      real[index] = first[source];
      imag[index] = second[source];
    }
    fft(real, imag, -1);
    // Z = A + iB with A, B real: A[k] = (Z[k] + conj Z[N-k]) / 2, B[k] = (Z[k] - conj Z[N-k]) / 2i
    for (let bin = 0; bin < BINS; bin++) {
      const mirror = (FFT_SIZE - bin) % FFT_SIZE;
      const at = bin * frames + frame;
      out[planes[0] + at] = 0.5 * (real[bin] + real[mirror]) * SCALE;
      out[planes[1] + at] = 0.5 * (imag[bin] - imag[mirror]) * SCALE;
      out[planes[2] + at] = 0.5 * (imag[bin] + imag[mirror]) * SCALE;
      out[planes[3] + at] = 0.5 * (real[mirror] - real[bin]) * SCALE;
    }
  }
}

/** Frames overlapping sample `index` of the padded signal. @param {number} index @param {number} frames */
function framesCovering(index, frames) {
  const first = index < FFT_SIZE ? 0 : Math.floor((index - FFT_SIZE) / HOP) + 1;
  const last = Math.min(Math.floor(index / HOP), frames - 1);
  return last - first + 1;
}

/**
 * Inverse of stftPair(): two spectra ([bin][frame] planes at the given offsets of `spectrum`)
 * back to `keep` samples each, like torch.istft (the imaginary parts of DC and Nyquist are
 * ignored, as by irfft).
 * @param {Float32Array} spectrum
 * @param {number[]} planes offsets: [first re, first im, second re, second im]
 * @param {number} frames
 * @param {Float32Array} first output, at least `keep` long
 * @param {Float32Array} second output
 * @param {number} keep
 */
export function istftPair(spectrum, planes, frames, first, second, keep) {
  const length = FFT_SIZE + HOP * (frames - 1);
  const sumFirst = new Float64Array(length);
  const sumSecond = new Float64Array(length);
  const real = new Float64Array(FFT_SIZE);
  const imag = new Float64Array(FFT_SIZE);
  for (let frame = 0; frame < frames; frame++) {
    // Z = A + iB from the half spectra, with conjugate symmetry for the upper bins
    for (let bin = 0; bin < BINS; bin++) {
      const at = bin * frames + frame;
      const edge = bin === 0 || bin === BINS - 1;
      const realA = spectrum[planes[0] + at];
      const imagA = edge ? 0 : spectrum[planes[1] + at];
      const realB = spectrum[planes[2] + at];
      const imagB = edge ? 0 : spectrum[planes[3] + at];
      real[bin] = realA - imagB;
      imag[bin] = imagA + realB;
      if (!edge) {
        real[FFT_SIZE - bin] = realA + imagB;
        imag[FFT_SIZE - bin] = realB - imagA;
      }
    }
    fft(real, imag, 1);
    const base = frame * HOP;
    for (let index = 0; index < FFT_SIZE; index++) {
      sumFirst[base + index] += real[index] * SCALE;
      sumSecond[base + index] += imag[index] * SCALE;
    }
  }
  for (let index = 0; index < keep; index++) {
    const cover = framesCovering(index + PAD, frames);
    first[index] = sumFirst[index + PAD] / cover;
    second[index] = sumSecond[index + PAD] / cover;
  }
}
