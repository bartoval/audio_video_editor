// @ts-check

/**
 * Minimal MP4/MOV demuxer for WebCodecs: the first video track's decoder
 * configuration and sample table. Reads only the boxes it needs, with
 * Blob.slice, so large files are never loaded whole.
 *
 * Supports H.264 (avc1/avc3), HEVC (hvc1/hev1), VP9 (vp09) and AV1 (av01)
 * in non-fragmented files; anything else returns null.
 */

/**
 * @typedef {Object} Mp4Sample
 * @property {number} offset - byte offset in the file
 * @property {number} size
 * @property {number} time - presentation time in seconds
 * @property {boolean} key
 */

/**
 * @typedef {Object} Mp4Track
 * @property {string} codec - WebCodecs codec string
 * @property {Uint8Array} [description] - codec configuration record
 * @property {number} codedWidth
 * @property {number} codedHeight
 * @property {number} rotation - clockwise degrees: 0, 90, 180 or 270
 * @property {Mp4Sample[]} samples - in decode order
 */

/** @typedef {{ type: string, data: number, end: number }} Box */

const decoder = new TextDecoder('latin1');

/**
 * Lists the boxes in view[start, end)
 * @param {DataView} view
 * @param {number} start
 * @param {number} end
 * @returns {Box[]}
 */
function boxes(view, start, end) {
  const list = [];

  for (let pos = start; pos + 8 <= end;) {
    let size = view.getUint32(pos);
    let header = 8;

    if (size === 1) {
      size = Number(view.getBigUint64(pos + 8));
      header = 16;
    } else if (size === 0) {
      size = end - pos;
    }

    if (size < header || pos + size > end) break;

    const type = decoder.decode(new Uint8Array(view.buffer, view.byteOffset + pos + 4, 4));
    list.push({ type, data: pos + header, end: pos + size });
    pos += size;
  }

  return list;
}

/**
 * @param {DataView} view
 * @param {Box | undefined} box
 * @param {...string} path
 * @returns {Box | undefined}
 */
function find(view, box, ...path) {
  return path.reduce(
    (current, type) => current && boxes(view, current.data, current.end).find(b => b.type === type),
    box
  );
}

/**
 * Finds the moov box by reading only the top-level box headers.
 * @param {Blob} blob
 * @returns {Promise<DataView | null>}
 */
async function readMoov(blob) {
  for (let pos = 0; pos + 8 <= blob.size;) {
    const head = new DataView(await blob.slice(pos, pos + 16).arrayBuffer());
    let size = head.getUint32(0);
    const type = decoder.decode(new Uint8Array(head.buffer, 4, 4));

    if (size === 1) size = Number(head.getBigUint64(8));
    else if (size === 0) size = blob.size - pos;
    if (size < 8) return null;

    if (type === 'moov') return new DataView(await blob.slice(pos, pos + size).arrayBuffer());
    if (type === 'moof') return null; // fragmented: samples live in the fragments

    pos += size;
  }

  return null;
}

const hex = (/** @type {number} */ n) => n.toString(16).toUpperCase();
const two = (/** @type {number} */ n) => String(n).padStart(2, '0');

/**
 * Codec string and description from a visual sample entry.
 * @param {DataView} view
 * @param {Box} entry
 * @returns {{ codec: string, description?: Uint8Array } | null}
 */
function codecOf(view, entry) {
  // VisualSampleEntry fields take 78 bytes before the child boxes
  const children = boxes(view, entry.data + 78, entry.end);
  const config = (/** @type {string} */ type) => children.find(b => b.type === type);
  const bytes = (/** @type {Box} */ box) =>
    new Uint8Array(view.buffer.slice(view.byteOffset + box.data, view.byteOffset + box.end));

  if (entry.type === 'avc1' || entry.type === 'avc3') {
    const avcC = config('avcC');
    if (!avcC) return null;
    const d = bytes(avcC);
    const byte = (/** @type {number} */ i) => d[i].toString(16).padStart(2, '0');

    return { codec: `${entry.type}.${byte(1)}${byte(2)}${byte(3)}`, description: d };
  }

  if (entry.type === 'hvc1' || entry.type === 'hev1') {
    const hvcC = config('hvcC');
    if (!hvcC) return null;
    const d = bytes(hvcC);
    const space = ['', 'A', 'B', 'C'][d[1] >> 6];
    const tier = d[1] & 0x20 ? 'H' : 'L';
    const profile = d[1] & 0x1f;
    let flags = new DataView(d.buffer).getUint32(2);
    let reversed = 0;
    for (let i = 0; i < 32; i++, flags >>>= 1) reversed = (reversed << 1) | (flags & 1);
    const constraints = Array.from(d.subarray(6, 12));
    while (constraints.length && constraints[constraints.length - 1] === 0) constraints.pop();
    const parts = [
      entry.type,
      `${space}${profile}`,
      hex(reversed >>> 0),
      `${tier}${d[12]}`,
      ...constraints.map(hex)
    ];

    return { codec: parts.join('.'), description: d };
  }

  if (entry.type === 'vp09') {
    const vpcC = config('vpcC');
    if (!vpcC) return null;
    const d = bytes(vpcC); // FullBox: version and flags first

    return { codec: `vp09.${two(d[4])}.${two(d[5])}.${two(d[6] >> 4)}` };
  }

  if (entry.type === 'av01') {
    const av1C = config('av1C');
    if (!av1C) return null;
    const d = bytes(av1C);
    const depth = d[2] & 0x40 ? (d[2] & 0x20 ? 12 : 10) : 8;

    return {
      codec: `av01.${d[1] >> 5}.${two(d[1] & 0x1f)}${d[2] & 0x80 ? 'H' : 'M'}.${two(depth)}`,
      description: d
    };
  }

  return null;
}

/**
 * Clockwise rotation from the track header matrix.
 * @param {DataView} view
 * @param {Box | undefined} tkhd
 */
function rotationOf(view, tkhd) {
  if (!tkhd) return 0;
  // matrix after version/flags, times, track id, duration, layer, volume...
  const matrix = tkhd.data + (view.getUint8(tkhd.data) === 1 ? 52 : 40);
  const a = view.getInt32(matrix);
  const b = view.getInt32(matrix + 4);

  if (a === 0 && b > 0) return 90;
  if (a === 0 && b < 0) return 270;
  if (a < 0) return 180;

  return 0;
}

/**
 * Sample table of a video track.
 * @param {DataView} view
 * @param {Box} stbl
 * @param {number} timescale
 * @param {number} shift - presentation offset of the edit list, in timescale units
 * @returns {Mp4Sample[] | null}
 */
function samplesOf(view, stbl, timescale, shift) {
  const table = (/** @type {string} */ type) => find(view, stbl, type);
  const u32 = (/** @type {Box} */ box, /** @type {number} */ at) => view.getUint32(box.data + at);
  const stsz = table('stsz');
  const stco = table('stco') || table('co64');
  const stsc = table('stsc');
  const stts = table('stts');
  if (!stsz || !stco || !stsc || !stts) return null;

  const count = u32(stsz, 8);
  const fixedSize = u32(stsz, 4);
  const sizes = Array.from({ length: count }, (_, i) => fixedSize || u32(stsz, 12 + i * 4));

  const chunkCount = u32(stco, 4);
  const chunkOffset = (/** @type {number} */ i) =>
    stco.type === 'co64' ? Number(view.getBigUint64(stco.data + 8 + i * 8)) : u32(stco, 8 + i * 4);

  const runs = Array.from({ length: u32(stsc, 4) }, (_, i) => ({
    firstChunk: u32(stsc, 8 + i * 12) - 1,
    perChunk: u32(stsc, 12 + i * 12)
  }));
  const offsets = [];
  for (let chunk = 0, run = 0, sample = 0; chunk < chunkCount && sample < count; chunk++) {
    while (run + 1 < runs.length && runs[run + 1].firstChunk <= chunk) run++;
    let offset = chunkOffset(chunk);
    for (let k = 0; k < runs[run].perChunk && sample < count; k++, sample++) {
      offsets.push(offset);
      offset += sizes[sample];
    }
  }

  // Counts in stts and ctts come from the file: a broken one must not loop for billions of samples
  const times = [];
  for (let i = 0, t = 0, entries = u32(stts, 4); i < entries && times.length <= count; i++) {
    const samples = u32(stts, 8 + i * 8);
    const delta = u32(stts, 12 + i * 8);
    for (let k = 0; k < samples && times.length <= count; k++, t += delta) times.push(t);
  }

  const ctts = table('ctts');
  if (ctts) {
    const signed = view.getUint8(ctts.data) === 1;
    for (let i = 0, index = 0, entries = u32(ctts, 4); i < entries; i++) {
      const samples = u32(ctts, 8 + i * 8);
      const offset = signed ? view.getInt32(ctts.data + 12 + i * 8) : u32(ctts, 12 + i * 8);
      for (let k = 0; k < samples && index < count; k++, index++) times[index] += offset;
    }
  }

  const stss = table('stss');
  const keys = stss
    ? new Set(Array.from({ length: u32(stss, 4) }, (_, i) => u32(stss, 8 + i * 4) - 1))
    : null;

  if (offsets.length !== count || times.length !== count) return null;

  return sizes.map((size, i) => ({
    offset: offsets[i],
    size,
    time: Math.max(0, (times[i] - shift) / timescale),
    key: keys ? keys.has(i) : true
  }));
}

/**
 * Reads the first video track of an MP4/MOV file.
 * @param {Blob} blob
 * @returns {Promise<Mp4Track | null>} null when the file or codec is not supported
 */
export async function readMp4Track(blob) {
  let view;
  try {
    view = await readMoov(blob);
  } catch {
    return null;
  }
  if (!view) return null;

  const moov = { type: 'moov', data: 8, end: view.byteLength };

  try {
    for (const trak of boxes(view, moov.data, moov.end).filter(b => b.type === 'trak')) {
      const mdia = find(view, trak, 'mdia');
      const hdlr = find(view, mdia, 'hdlr');
      const handler = hdlr && decoder.decode(new Uint8Array(view.buffer, hdlr.data + 8, 4));
      if (handler !== 'vide') continue;

      const mdhd = find(view, mdia, 'mdhd');
      const stbl = find(view, mdia, 'minf', 'stbl');
      const stsd = find(view, stbl, 'stsd');
      if (!mdhd || !stbl || !stsd) return null;

      const timescale = view.getUint32(mdhd.data + (view.getUint8(mdhd.data) === 1 ? 20 : 12));
      const entry = boxes(view, stsd.data + 8, stsd.end)[0];
      const config = entry && codecOf(view, entry);
      if (!config || !timescale) return null;

      // Edit list: the first media time shown, e.g. the delay added for B-frames
      const elst = find(view, trak, 'edts', 'elst');
      let shift = 0;
      if (elst && view.getUint32(elst.data + 4) > 0) {
        const time =
          view.getUint8(elst.data) === 1
            ? Number(view.getBigInt64(elst.data + 16))
            : view.getInt32(elst.data + 12);
        if (time > 0) shift = time;
      }

      const samples = samplesOf(view, stbl, timescale, shift);
      if (!samples?.length) return null;

      return {
        ...config,
        codedWidth: view.getUint16(entry.data + 24),
        codedHeight: view.getUint16(entry.data + 26),
        rotation: rotationOf(view, find(view, trak, 'tkhd')),
        samples
      };
    }
  } catch {
    // Truncated or malformed boxes
  }

  return null;
}
