import { describe, it, expect } from 'vitest';
import {
  MAX_WAV_BYTES,
  createEncoder,
  seedOf,
  seeded,
  wavBytes,
  wavHeader,
  writeWav
} from '../wav';

/** A WritableStream that keeps what it receives, and the bytes joined */
const memoryStream = () => {
  const chunks = [];
  const stream = new WritableStream({ write: chunk => chunks.push(chunk.slice()) });
  const bytes = () => {
    const all = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
    chunks.reduce((offset, chunk) => (all.set(chunk, offset), offset + chunk.byteLength), 0);
    return all;
  };

  return { stream, chunks, bytes };
};

const text = (view, offset) =>
  String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));

/** The integer samples of PCM bytes */
const decode = (bytes, bits) => {
  if (bits === 16)
    return Int32Array.from(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.length / 2));
  return Int32Array.from({ length: bytes.length / 3 }, (_, i) => {
    const value = bytes[i * 3] | (bytes[i * 3 + 1] << 8) | (bytes[i * 3 + 2] << 16);
    return value & 0x800000 ? value - 0x1000000 : value;
  });
};

const RATE = 48000;
/** Frames of the measures: a power of two, the tone a whole number of cycles in them */
const N = 1 << 16;

/** Interleaved stereo: `left(i)` and `right(i)` */
const stereo = (frames, left, right = left) =>
  Float32Array.from({ length: frames * 2 }, (_, i) => (i % 2 ? right(i >> 1) : left(i >> 1)));

/** One channel of interleaved samples */
const channel = (samples, index) => samples.filter((_, i) => i % 2 === index);

/** The power at one DFT bin (Goertzel) */
const binPower = (samples, bin) => {
  const coefficient = 2 * Math.cos((2 * Math.PI * bin) / samples.length);
  let s1 = 0;
  let s2 = 0;
  for (const sample of samples) {
    const s0 = sample + coefficient * s1 - s2;
    s2 = s1;
    s1 = s0;
  }
  return s1 * s1 + s2 * s2 - coefficient * s1 * s2;
};

const largest = values => values.reduce((most, value) => Math.max(most, value), -Infinity);
const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
const variance = values => {
  const average = mean(values);
  return mean(values.map(value => (value - average) ** 2));
};

describe('wavHeader', () => {
  it.each([
    [16, 1, 4],
    [24, 1, 6],
    [32, 3, 8]
  ])('describes %i bits: format %i, %i bytes a frame', (bits, tag, blockAlign) => {
    const view = new DataView(
      wavHeader({ sampleRate: 44100, channels: 2, frames: 10, bits }).buffer
    );

    expect(text(view, 0)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 10 * blockAlign);
    expect(text(view, 8)).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(tag);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(44100);
    expect(view.getUint32(28, true)).toBe(44100 * blockAlign);
    expect(view.getUint16(32, true)).toBe(blockAlign);
    expect(view.getUint16(34, true)).toBe(bits);
    expect(text(view, 36)).toBe('data');
    expect(view.getUint32(40, true)).toBe(10 * blockAlign);
  });

  it('sizes a file, and knows the most a WAV holds', () => {
    expect(wavBytes({ channels: 2, frames: 48000, bits: 24 })).toBe(44 + 48000 * 6);
    expect(MAX_WAV_BYTES).toBe(2 ** 32 - 1);
  });
});

describe('the encoder', () => {
  it('writes float samples as they are, and their peak', () => {
    const samples = Float32Array.from([0.25, -1.5, 1e-9, 0.75]);
    const encoder = createEncoder({ bits: 32, channels: 2, seed: 1 });

    expect(new Float32Array(encoder.encode(samples).slice().buffer)).toEqual(samples);
    expect(encoder.stats()).toEqual({ peak: 1.5, clipped: 0 });
  });

  it.each([16, 24])(
    '%i-bit: within 1.5 LSB (TPDF ±1 plus rounding), the error zero-mean with variance 1/4 LSB²',
    bits => {
      const scale = 2 ** (bits - 1);
      let seed = 3;
      const noise = size => () =>
        ((seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32 - 0.5) * size;
      const errorsOf = samples =>
        Array.from(
          decode(createEncoder({ bits, channels: 2, seed: 7 }).encode(samples), bits),
          (value, i) => value - samples[i] * scale
        );

      // Over the whole scale
      expect(largest(errorsOf(stereo(N, noise(1.9))).map(Math.abs))).toBeLessThan(1.5);
      // At −26 dBFS, where float32 is far finer than the LSB: every rounding falls elsewhere
      const errors = errorsOf(stereo(N, noise(0.1)));
      // Over 1 LSB: 1/24 of them for TPDF plus rounding
      const over = errors.filter(error => Math.abs(error) > 1).length / errors.length;
      expect(over).toBeGreaterThan(0.035);
      expect(over).toBeLessThan(0.048);
      // Its mean within three standard errors of 0; its variance 1/6 (dither) + 1/12 (rounding)
      expect(Math.abs(mean(errors))).toBeLessThan(3 * Math.sqrt(0.25 / errors.length));
      expect(variance(errors)).toBeCloseTo(0.25, 2);
    }
  );

  it('leaves no harmonic of a low sine, which rounding alone leaves, nor its trace in the error', () => {
    const scale = 2 ** 15;
    const bin = 1365;
    // 2.5 LSB at about 1 kHz
    const tone = Float32Array.from(
      { length: N },
      (_, i) => (2.5 / scale) * Math.sin((2 * Math.PI * bin * i) / N)
    );
    const samples = stereo(N, i => tone[i]);
    const dithered = channel(
      decode(createEncoder({ bits: 16, channels: 2, seed: 11 }).encode(samples), 16),
      0
    );
    const rounded = Array.from(tone, value => Math.round(value * scale));

    // The noise each bin gets from an error of variance 1/4 LSB²
    const floor = N * 0.25;
    const harmonics = output =>
      [2, 3, 4, 5, 6, 7, 8, 9].map(
        harmonic => 10 * Math.log10(binPower(output, harmonic * bin) / floor)
      );
    const withDither = harmonics(dithered);
    const withoutDither = harmonics(rounded);

    // Rounding alone: harmonics 34 dB over the dithered floor; with dither, none above it
    expect(largest(withDither)).toBeLessThan(10);
    expect(largest(withoutDither)).toBeGreaterThan(30);
    // The tone itself comes through whole
    expect(
      binPower(dithered, bin) /
        binPower(
          tone.map(value => value * scale),
          bin
        )
    ).toBeCloseTo(1, 1);

    // The error is not correlated with the signal
    const errors = Array.from(dithered, (value, i) => value - tone[i] * scale);
    const signal = Array.from(tone, value => value * scale);
    const covariance =
      mean(errors.map((error, i) => error * signal[i])) - mean(errors) * mean(signal);
    const correlation = covariance / Math.sqrt(variance(errors) * variance(signal));
    expect(Math.abs(correlation)).toBeLessThan(3 / Math.sqrt(N));
  });

  it("dithers each channel by its own numbers, the same for the same file's seed", () => {
    const silence = new Float32Array(N * 2);
    const encode = seed => createEncoder({ bits: 24, channels: 2, seed }).encode(silence);
    const once = encode(seedOf('mix.wav'));
    const left = channel(decode(once, 24), 0);
    const right = channel(decode(once, 24), 1);
    const correlation =
      mean(Array.from(left, (value, i) => value * right[i])) /
      Math.sqrt(variance(left) * variance(right));

    expect(encode(seedOf('mix.wav'))).toEqual(once);
    expect(encode(seedOf('mix - Vox.wav'))).not.toEqual(once);
    expect(Math.abs(correlation)).toBeLessThan(3 / Math.sqrt(N));
  });

  it('holds samples over full scale at it, and counts them', () => {
    const encoder = createEncoder({ bits: 16, channels: 2, seed: 1 });
    const written = decode(encoder.encode(Float32Array.from([1.5, -2, 0.5, 1])), 16);

    expect(Array.from(written.slice(0, 2))).toEqual([32767, -32768]);
    expect(encoder.stats()).toEqual({ peak: 1, clipped: 2 });
  });

  it('draws the same numbers from the same seed in every runtime', () => {
    const draw = seeded(42);
    expect([draw(), draw(), draw()]).toEqual([2581720956, 1925393290, 3661312704]);
  });
});

describe('writeWav', () => {
  it('writes each piece as it comes, and takes the next only then', async () => {
    const { stream, chunks } = memoryStream();
    const taken = [];
    async function* pieces() {
      for (const length of [48000, 48000, 10]) {
        // What was taken before this piece is written already
        taken.push(chunks.length);
        yield new Float32Array(length * 2);
      }
    }

    const stats = await writeWav(pieces(), stream, {
      sampleRate: RATE,
      channels: 2,
      frames: 96010,
      bits: 24,
      seed: 1
    });

    expect(chunks.map(chunk => chunk.byteLength)).toEqual([44, 48000 * 6, 48000 * 6, 10 * 6]);
    expect(taken).toEqual([1, 2, 3]);
    expect(stats.clipped).toBe(0);
  });

  it('rejects pieces that do not add up to the frames of its header', async () => {
    const { stream } = memoryStream();
    const format = { sampleRate: RATE, channels: 2, frames: 3, bits: 16, seed: 1 };

    await expect(writeWav([new Float32Array(4)], stream, format)).rejects.toThrow(
      'The WAV has 2 frames, not 3'
    );
  });
});
