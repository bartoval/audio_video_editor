// @ts-check

import { LABEL } from '../../../config/constants';

/**
 * AIFF and AIFF-C, read by us (ADR 016): mediabunny has no AIFF reader. The COMM and SSND
 * chunks; big-endian PCM of 8, 16, 24 or 32 bits (AIFF, and AIFF-C `NONE` or `twos`),
 * little-endian PCM (AIFF-C `sowt`), big-endian float (AIFF-C `fl32`). Anything else is
 * rejected with a message that names its encoding. Read in pieces, never the whole file.
 */

/** Frames read at a time */
const PIECE = 65536;

/** @typedef {{ bits: number, float: boolean, littleEndian: boolean, name: string }} Encoding */

/** AIFF-C's compression types we read */
const ENCODINGS = {
  NONE: { float: false, littleEndian: false },
  twos: { float: false, littleEndian: false },
  sowt: { float: false, littleEndian: true },
  fl32: { float: true, littleEndian: false },
  FL32: { float: true, littleEndian: false }
};

/** @param {Blob} file @param {number} start @param {number} length */
const view = async (file, start, length) =>
  new DataView(await file.slice(start, start + length).arrayBuffer());

/** @param {DataView} data @param {number} at */
const text = (data, at) => String.fromCharCode(...[0, 1, 2, 3].map(k => data.getUint8(at + k)));

/** An 80-bit extended float (the rate in COMM) */
const extended = (/** @type {DataView} */ data, /** @type {number} */ at) => {
  const exponent = (data.getUint16(at) & 0x7fff) - 16383;
  const high = data.getUint32(at + 2);
  const low = data.getUint32(at + 6);
  return high * 2 ** (exponent - 31) + low * 2 ** (exponent - 63);
};

/** Whether a file is AIFF or AIFF-C, from its first 12 bytes */
export async function isAiff(/** @type {Blob} */ file) {
  if (file.size < 12) return false;
  const head = await view(file, 0, 12);
  return text(head, 0) === 'FORM' && ['AIFF', 'AIFC'].includes(text(head, 8));
}

/**
 * Reads an AIFF file at its own rate, in pieces
 * @param {Blob} file
 * @param {(channels: Float32Array[]) => (void | Promise<void>)} onPiece - planar, in order
 * @param {(info: { sampleRate: number, channels: number, codec: string }) => void} [onInfo]
 */
export async function readAiff(file, onPiece, onInfo) {
  const head = await view(file, 0, 12);
  const compressed = text(head, 8) === 'AIFC';

  /** @type {{ channels: number, frames: number, sampleRate: number, encoding: Encoding } | null} */
  let format = null;
  /** @type {number | null} */
  let data = null;
  for (let at = 12; at + 8 <= file.size;) {
    const chunk = await view(file, at, 8);
    const id = text(chunk, 0);
    const size = chunk.getUint32(4);
    if (id === 'COMM') {
      const comm = await view(file, at + 8, Math.min(size, 64));
      const bits = comm.getUint16(6);
      const type = compressed ? text(comm, 18) : 'NONE';
      const known = ENCODINGS[/** @type {keyof typeof ENCODINGS} */ (type)];
      const fits = known && (known.float ? bits === 32 : [8, 16, 24, 32].includes(bits));
      if (!fits) throw new Error(LABEL.AIFF_UNSUPPORTED(`${type.trim()} ${bits}-bit`));
      format = {
        channels: comm.getUint16(0),
        frames: comm.getUint32(2),
        sampleRate: extended(comm, 8),
        encoding: { bits, ...known, name: `${type} ${bits}-bit` }
      };
    } else if (id === 'SSND') {
      const offset = (await view(file, at + 8, 4)).getUint32(0);
      data = at + 16 + offset;
    }
    at += 8 + size + (size % 2);
  }
  if (!format || data === null) throw new Error(LABEL.AIFF_UNSUPPORTED('no sound data'));

  const { channels, frames, sampleRate, encoding } = format;
  const codec = `aiff ${encoding.name}`;
  onInfo?.({ sampleRate, channels, codec });

  const bytes = encoding.bits / 8;
  const scale = 2 ** (encoding.bits - 1);
  for (let start = 0; start < frames; start += PIECE) {
    const count = Math.min(PIECE, frames - start);
    const piece = await view(file, data + start * channels * bytes, count * channels * bytes);
    const planes = Array.from({ length: channels }, () => new Float32Array(count));
    for (let i = 0; i < count; i++) {
      for (let c = 0; c < channels; c++) {
        const at = (i * channels + c) * bytes;
        planes[c][i] = sample(piece, at, encoding) / (encoding.float ? 1 : scale);
      }
    }
    await onPiece(planes);
  }
  return { sampleRate, channels, codec, frames };
}

/** One sample as its integer value, or the float itself */
const sample = (
  /** @type {DataView} */ data,
  /** @type {number} */ at,
  /** @type {Encoding} */ encoding
) => {
  const { bits, float, littleEndian } = encoding;
  if (float) return data.getFloat32(at, littleEndian);
  if (bits === 8) return data.getInt8(at);
  if (bits === 16) return data.getInt16(at, littleEndian);
  if (bits === 32) return data.getInt32(at, littleEndian);
  const [first, second, third] = [0, 1, 2].map(k => data.getUint8(at + k));
  const value = littleEndian
    ? first | (second << 8) | (third << 16)
    : (first << 16) | (second << 8) | third;
  return value & 0x800000 ? value - 0x1000000 : value;
};
