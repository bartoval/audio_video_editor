// @ts-check

/**
 * WAV files as the export writes them (ADR 022), a piece at a time: 32-bit float as rendered, or
 * 24-bit and 16-bit PCM, rounded after TPDF dither and held within full scale.
 *
 * @typedef {16 | 24 | 32} BitDepth - 32: IEEE float
 * @typedef {{ sampleRate: number, channels: number, frames: number, bits: BitDepth }} WavFormat
 * @typedef {{ peak: number, clipped: number }} WavStats - the largest sample written, as a share
 *   of full scale; how many samples were over full scale (held at it)
 */

const HEADER_BYTES = 44;
/** The most a WAV file holds: its sizes are 32-bit */
export const MAX_WAV_BYTES = 0xffffffff;
/** Each channel's generator is seeded this far from the one before */
const CHANNEL_SEED = 0x9e3779b9;

/** @param {Pick<WavFormat, 'channels' | 'frames' | 'bits'>} format */
export const wavBytes = ({ channels, frames, bits }) =>
  HEADER_BYTES + frames * channels * (bits / 8);

/**
 * A WAV header: PCM, or IEEE float for 32 bits
 * @param {WavFormat} format
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function wavHeader({ sampleRate, channels, frames, bits }) {
  const blockAlign = channels * (bits / 8);
  const dataSize = frames * blockAlign;
  const view = new DataView(new ArrayBuffer(HEADER_BYTES));
  const text = (/** @type {number} */ offset, /** @type {string} */ value) =>
    [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));

  text(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, bits === 32 ? 3 : 1, true);
  view.setUint16(22, channels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bits, true);
  text(36, 'data');
  view.setUint32(40, dataSize, true);

  return new Uint8Array(view.buffer);
}

/**
 * A file's seed, from its name: the same name dithers the same way
 * @param {string} name
 */
export function seedOf(name) {
  // FNV-1a
  let hash = 0x811c9dc5;
  for (const char of name) hash = Math.imul(hash ^ char.charCodeAt(0), 0x01000193);
  return hash >>> 0;
}

/**
 * A generator of uniform 32-bit integers from a seed (mulberry32): integer math, the same
 * numbers in every runtime
 * @param {number} seed
 */
export function seeded(seed) {
  let state = seed | 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return (value ^ (value >>> 14)) >>> 0;
  };
}

/**
 * Turns interleaved float samples into a WAV's sample bytes. Float as they are; PCM scaled to
 * full scale (2^(bits − 1)), plus TPDF dither of ±1 LSB (the difference of two uniform draws,
 * from a generator of each channel's own, seeded from `seed`), rounded and held within full scale.
 * @param {{ bits: BitDepth, channels: number, seed: number }} options
 */
export function createEncoder({ bits, channels, seed }) {
  const random = Array.from({ length: channels }, (_, channel) =>
    seeded(seed + channel * CHANNEL_SEED)
  );
  const scale = 2 ** (bits - 1);
  const most = scale - 1;
  let peak = 0;
  let clipped = 0;

  return {
    /**
     * @param {Float32Array} samples - interleaved, whole frames
     * @returns {Uint8Array}
     */
    encode(samples) {
      if (bits === 32) {
        // Indexed: an iterator over a typed array is several times slower
        for (let i = 0; i < samples.length; i++) {
          const size = Math.abs(samples[i]);
          if (size > peak) peak = size;
        }
        // Little-endian, as is every platform browsers run on
        return new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength);
      }
      const bytes = new Uint8Array(samples.length * (bits / 8));
      const pcm16 = bits === 16 ? new Int16Array(bytes.buffer) : null;
      for (let i = 0, channel = 0; i < samples.length; i++) {
        const sample = samples[i];
        const draw = random[channel];
        const dither = (draw() - draw()) / 4294967296;
        let value = Math.round(sample * scale + dither);
        if (sample > 1 || sample < -1) clipped++;
        if (value > most) value = most;
        else if (value < -scale) value = -scale;
        const size = Math.abs(value);
        if (size > peak) peak = size;
        if (pcm16) {
          pcm16[i] = value;
        } else {
          bytes[i * 3] = value & 0xff;
          bytes[i * 3 + 1] = (value >> 8) & 0xff;
          bytes[i * 3 + 2] = (value >> 16) & 0xff;
        }
        channel = channel + 1 === channels ? 0 : channel + 1;
      }
      return bytes;
    },
    /** @returns {WavStats} */
    stats: () => ({ peak: bits === 32 ? peak : peak / scale, clipped })
  };
}

/**
 * Write audio handed on in pieces as a WAV file, each piece as it comes, and close the stream:
 * the whole audio is never in memory. A failure aborts the stream.
 * @param {AsyncIterable<Float32Array> | Iterable<Float32Array>} pieces - interleaved, whole frames
 * @param {WritableStream} writable
 * @param {WavFormat & { seed: number }} format - frames: of all the pieces, for the header
 * @returns {Promise<WavStats>}
 */
export async function writeWav(pieces, writable, format) {
  const { channels, frames } = format;
  const writer = writable.getWriter();
  const encoder = createEncoder(format);

  try {
    await writer.write(wavHeader(format));

    let written = 0;
    for await (const samples of pieces) {
      await writer.write(encoder.encode(samples));
      written += samples.length / channels;
    }
    if (written !== frames) throw new Error(`The WAV has ${written} frames, not ${frames}`);

    await writer.close();
  } catch (error) {
    await writer.abort(error).catch(() => {});
    throw error;
  }
  return encoder.stats();
}
