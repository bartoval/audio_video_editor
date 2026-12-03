// @ts-check
/**
 * Sample-rate conversion as steammeros does it (resample.cpp), itself a port of
 * julius.resample_frac (Alexandre Défossez, MIT License), the resampler the original SCNet
 * inference uses: windowed-sinc polyphase filter, 24 zero crossings, cutoff at 94.5% of the lower
 * Nyquist, edges padded by repeating the first and last sample.
 */

const ZEROS = 24;
const ROLLOFF = 0.945;
// Largest filter table, in floats (16 MiB): rates whose ratio does not simplify need gigabytes
const MAX_TABLE = 4 * 1024 * 1024;

/** @param {number} first @param {number} second */
const gcd = (first, second) => (second === 0 ? first : gcd(second, first % second));

/** Context on each side of the filter, as julius computes it. @param {number} from @param {number} to */
const filterWidth = (from, to) => Math.ceil((ZEROS * from) / (Math.min(from, to) * ROLLOFF));

/** Whether converting between these rates keeps the filter small. @param {number} fromRate @param {number} toRate */
export function resamplingPractical(fromRate, toRate) {
  if (fromRate <= 0 || toRate <= 0) return false;
  const divisor = gcd(fromRate, toRate);
  const [from, to] = [fromRate / divisor, toRate / divisor];
  return to * (2 * filterWidth(from, to) + from) <= MAX_TABLE;
}

/**
 * A converter between two rates: one filter per output phase, built once.
 * @param {number} fromRate
 * @param {number} toRate
 */
export function createResampler(fromRate, toRate) {
  const divisor = gcd(fromRate, toRate);
  const from = fromRate / divisor;
  const to = toRate / divisor;
  const width = from === to ? 0 : filterWidth(from, to);
  const cutoff = Math.min(from, to) * ROLLOFF;
  const size = 2 * width + from;

  /** @type {{ taps: Float32Array, first: number, last: number }[]} */
  const phases = [];
  if (from !== to) {
    for (let phase = 0; phase < to; phase++) {
      const taps = new Float32Array(size);
      let first = size;
      let last = 0;
      let sum = 0;
      for (let k = 0; k < size; k++) {
        const t = ((k - width) / from - phase / to) * cutoff;
        if (Math.abs(t) >= ZEROS) continue; // the window is zero out there
        const x = t * Math.PI;
        const value = (x === 0 ? 1 : Math.sin(x) / x) * Math.cos(x / ZEROS / 2) ** 2;
        taps[k] = value;
        sum += value;
        first = Math.min(first, k);
        last = k + 1;
      }
      for (let k = 0; k < size; k++) taps[k] = taps[k] / sum;
      phases.push({ taps, first, last });
    }
  }

  /**
   * julius' length rule, floor(length * to / from), computed through a float32 like julius
   * so that long signals get the same length.
   * @param {number} length
   */
  const outputLength = length => Math.floor(Math.fround((to * length) / from));

  /**
   * Converts a signal given in pieces, in order, `length` samples in all: each output sample is
   * produced as soon as the input around it has arrived. push() returns the new output samples.
   * @param {number} length
   */
  const stream = length => {
    const count = outputLength(length);
    // Input window: padded positions [base, base + buffer's content); padded = signal shifted by
    // `width`, with the first and last samples repeated past the edges
    let buffer = new Float32Array(Math.max(4 * size, 1 << 16));
    let filled = 0;
    let base = 0;
    let received = 0;
    let produced = 0;

    /** @param {Float32Array} values */
    const append = values => {
      if (filled + values.length > buffer.length) {
        const keep = Math.floor(produced / to) * from - base; // first padded index still needed
        buffer.copyWithin(0, keep, filled);
        filled -= keep;
        base += keep;
        if (filled + values.length > buffer.length) {
          const larger = new Float32Array(2 * (filled + values.length));
          larger.set(buffer.subarray(0, filled));
          buffer = larger;
        }
      }
      buffer.set(values, filled);
      filled += values.length;
    };

    /** Output samples whose window lies within the padded input received so far. */
    const drain = () => {
      const available = base + filled;
      const outputs = [];
      while (produced < count) {
        const phase = phases[produced % to];
        const start = Math.floor(produced / to) * from;
        if (start + phase.last > available) break;
        let value = 0;
        const offset = start - base;
        for (let k = phase.first; k < phase.last; k++) value += phase.taps[k] * buffer[offset + k];
        outputs.push(value);
        produced++;
      }
      return Float32Array.from(outputs);
    };

    return {
      /** @param {Float32Array} piece the next input samples */
      push(piece) {
        if (from === to) return piece;
        if (piece.length === 0) return new Float32Array(0);
        if (received === 0) append(new Float32Array(width).fill(piece[0]));
        received += piece.length;
        append(piece);
        if (received === length)
          append(new Float32Array(width + from).fill(piece[piece.length - 1]));
        return drain();
      }
    };
  };

  return {
    outputLength,
    stream,
    /** Converts a whole signal. @param {Float32Array} signal */
    run: signal => (signal.length === 0 ? new Float32Array(0) : stream(signal.length).push(signal))
  };
}
