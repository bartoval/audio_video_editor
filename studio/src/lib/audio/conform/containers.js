// @ts-check

/**
 * What containers say of an audio's true length (ADR 016): the encoder's delay and padding are
 * not audio, and saved clips point at frames of the audio without them. Each reader returns null
 * when the information is missing or in a form it does not understand: the import then lets the
 * browser decode the file, as it always has. Never a guessed trim.
 */

/** @param {Blob} file @param {number} start @param {number} length */
const bytesOf = async (file, start, length) =>
  new Uint8Array(await file.slice(start, start + length).arrayBuffer());

/** @param {Uint8Array} bytes @param {number} at */
const text = (bytes, at, length = 4) => String.fromCharCode(...bytes.subarray(at, at + length));

/** @param {Uint8Array} bytes @param {number} at */
const u32 = (bytes, at) =>
  ((bytes[at] << 24) | (bytes[at + 1] << 16) | (bytes[at + 2] << 8) | bytes[at + 3]) >>> 0;

/** @param {Uint8Array} bytes @param {number} at */
const u64 = (bytes, at) => u32(bytes, at) * 2 ** 32 + u32(bytes, at + 4);

/**
 * An MP3's length without its encoder's delay and padding, from the LAME tag in its Xing or Info
 * frame (LAME and FFmpeg write it): frames × samples per frame − delay − padding. Null without
 * that tag, or with a frame count missing.
 * @param {Blob} file
 * @returns {Promise<number | null>} frames at the file's rate
 */
export async function mp3Length(file) {
  const head = await bytesOf(file, 0, 10);
  let start = 0;
  if (text(head, 0, 3) === 'ID3') {
    const size = (head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9];
    start = 10 + size + (head[5] & 0x10 ? 10 : 0);
  }
  const bytes = await bytesOf(file, start, 65536);
  let at = 0;
  while (at + 4 <= bytes.length && !(bytes[at] === 0xff && (bytes[at + 1] & 0xe0) === 0xe0)) at++;
  if (at + 4 > bytes.length) return null;

  // MPEG-1 (3), 2 (2) or 2.5 (0); Layer III only
  const version = (bytes[at + 1] >> 3) & 3;
  if (version === 1 || ((bytes[at + 1] >> 1) & 3) !== 1) return null;
  const mono = ((bytes[at + 3] >> 6) & 3) === 3;
  const sideInfo = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  const xing = at + 4 + sideInfo;
  if (!['Xing', 'Info'].includes(text(bytes, xing))) return null;
  const flags = u32(bytes, xing + 4);
  if (!(flags & 1)) return null;
  const frames = u32(bytes, xing + 8);
  const lame = xing + 12 + (flags & 2 ? 4 : 0) + (flags & 4 ? 100 : 0) + (flags & 8 ? 4 : 0);
  if (lame + 24 > bytes.length || !['LAME', 'Lavf', 'Lavc'].includes(text(bytes, lame))) {
    return null;
  }
  const delay = (bytes[lame + 21] << 4) | (bytes[lame + 22] >> 4);
  const padding = ((bytes[lame + 22] & 0x0f) << 8) | bytes[lame + 23];
  const perFrame = version === 3 ? 1152 : 576;
  return frames * perFrame - delay - padding;
}

/**
 * The boxes of an MP4 region, by type: [type, data start, data end]
 * @param {Uint8Array} bytes @param {number} from @param {number} to
 */
function* boxes(bytes, from, to) {
  for (let at = from; at + 8 <= to;) {
    let size = u32(bytes, at);
    let header = 8;
    if (size === 1) {
      size = u64(bytes, at + 8);
      header = 16;
    } else if (size === 0) size = to - at;
    if (size < header || at + size > to) return;
    yield /** @type {[string, number, number]} */ ([text(bytes, at + 4), at + header, at + size]);
    at += size;
  }
}

/** @param {Uint8Array} bytes @param {number} from @param {number} to @param {string} type */
const child = (bytes, from, to, type) => {
  for (const box of boxes(bytes, from, to)) if (box[0] === type) return box;
  return null;
};

/**
 * An MP4's (M4A's) declared length of its first sound track, from its edit list: one edit that
 * starts the media at a time of it and plays at normal speed. Null without an edit list, or with
 * one of another form (several edits, an empty edit, another speed).
 * @param {Blob} file
 * @returns {Promise<number | null>} seconds
 */
export async function mp4Duration(file) {
  /** @type {[number, number] | null} */
  let moov = null;
  for (let at = 0; at + 8 <= file.size && !moov;) {
    const head = await bytesOf(file, at, 16);
    let size = u32(head, 0);
    if (size === 1) size = u64(head, 8);
    else if (size === 0) size = file.size - at;
    if (size < 8) return null;
    if (text(head, 4) === 'moov') moov = [at, size];
    at += size;
  }
  if (!moov) return null;
  const bytes = await bytesOf(file, moov[0], moov[1]);
  const top = [...boxes(bytes, 0, bytes.length)][0];
  if (!top || top[0] !== 'moov') return null;

  const mvhd = child(bytes, top[1], top[2], 'mvhd');
  if (!mvhd) return null;
  const timescale = u32(bytes, mvhd[1] + (bytes[mvhd[1]] === 1 ? 20 : 12));

  for (const [type, from, to] of boxes(bytes, top[1], top[2])) {
    if (type !== 'trak') continue;
    const mdia = child(bytes, from, to, 'mdia');
    const hdlr = mdia && child(bytes, mdia[1], mdia[2], 'hdlr');
    if (!hdlr || text(bytes, hdlr[1] + 8) !== 'soun') continue;

    const edts = child(bytes, from, to, 'edts');
    const elst = edts && child(bytes, edts[1], edts[2], 'elst');
    if (!elst || timescale === 0) return null;
    const wide = bytes[elst[1]] === 1;
    if (u32(bytes, elst[1] + 4) !== 1) return null;
    const entry = elst[1] + 8;
    const duration = wide ? u64(bytes, entry) : u32(bytes, entry);
    const mediaHigh = u32(bytes, entry + (wide ? 8 : 4));
    const rate = entry + (wide ? 16 : 8);
    // A negative media time (an empty edit) or another speed: not understood
    if (mediaHigh & 0x80000000 || u32(bytes, rate) !== 0x00010000) return null;
    return duration / timescale;
  }
  return null;
}

/** Samples (48 kHz) of an Opus packet, from its TOC byte (RFC 6716, 3.1) */
const opusSamples = (/** @type {Uint8Array} */ packet) => {
  if (!packet.length) return 0;
  const config = packet[0] >> 3;
  const tenths =
    config < 12
      ? [100, 200, 400, 600][config & 3]
      : config < 16
        ? [100, 200][config & 1]
        : [25, 50, 100, 200][config & 3];
  const code = packet[0] & 3;
  const count = code === 0 ? 1 : code === 3 ? (packet[1] ?? 0) & 0x3f : 2;
  return (count * tenths * 48) / 10;
};

/**
 * An Ogg Opus stream's start and end, from its granule positions, and its pre-skip
 * (RFC 7845): its audio is end − preSkip frames at 48 kHz when it starts at granule 0.
 * Null for anything but one logical Opus stream.
 * @param {Blob} file
 * @returns {Promise<{ start: number, end: number, preSkip: number } | null>}
 */
export async function opusGranules(file) {
  /** Pages from the start: serial, granule, and the packets they complete */
  let preSkip = -1;
  let serial = -1;
  /** @type {number[]} */
  let partial = [];
  let packets = 0;
  for (let at = 0; at + 27 <= file.size;) {
    const head = await bytesOf(file, at, 27 + 255);
    if (text(head, 0) !== 'OggS') return null;
    const count = head[26];
    const lacing = head.subarray(27, 27 + count);
    const bodySize = lacing.reduce((sum, value) => sum + value, 0);
    const body = await bytesOf(file, at + 27 + count, bodySize);
    const pageSerial = new DataView(head.buffer, head.byteOffset).getUint32(14, true);
    if (serial === -1) serial = pageSerial;
    else if (pageSerial !== serial) return null;
    const granule = Number(new DataView(head.buffer, head.byteOffset).getBigInt64(6, true));

    let samples = 0;
    let audio = false;
    let offset = 0;
    for (const value of lacing) {
      partial.push(...body.subarray(offset, offset + value));
      offset += value;
      if (value === 255) continue;
      const packet = Uint8Array.from(partial);
      partial = [];
      if (packets === 0) {
        if (text(packet, 0, 8) !== 'OpusHead') return null;
        preSkip = packet[10] | (packet[11] << 8);
      } else if (packets > 1) {
        samples += opusSamples(packet);
        audio = true;
      }
      packets++;
    }
    if (audio) {
      const start = granule - samples;
      const end = await lastGranule(file, serial);
      return end === null ? null : { start, end, preSkip };
    }
    at += 27 + count + bodySize;
  }
  return null;
}

/** The granule of the last page that completes a packet, for one serial; null if another shows */
async function lastGranule(/** @type {Blob} */ file, /** @type {number} */ serial) {
  const span = Math.min(file.size, 65536 * 2);
  const tail = await bytesOf(file, file.size - span, span);
  const view = new DataView(tail.buffer, tail.byteOffset);
  for (let at = tail.length - 27; at >= 0; at--) {
    if (text(tail, at) !== 'OggS') continue;
    if (view.getUint32(at + 14, true) !== serial) return null;
    const granule = Number(view.getBigInt64(at + 6, true));
    if (granule !== -1) return granule;
  }
  return null;
}
