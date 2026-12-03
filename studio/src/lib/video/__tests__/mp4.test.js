import { describe, it, expect } from 'vitest';
import { readMp4Track } from '../mp4';

// --- a tiny MP4 writer, enough to build the boxes the demuxer reads ---

const u8 = (...values) => Uint8Array.from(values);
const u16 = n => u8(n >> 8, n & 0xff);
const u32 = n => u8((n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff);
const i32 = n => u32(n >>> 0);
const ascii = text => Uint8Array.from(text, c => c.charCodeAt(0));
const zeros = n => new Uint8Array(n);
const concat = (...parts) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  parts.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
};
const box = (type, ...parts) => {
  const body = concat(...parts);
  return concat(u32(8 + body.length), ascii(type), body);
};
const fullBox = (type, ...parts) => box(type, zeros(4), ...parts);
const table = (type, rows) => fullBox(type, u32(rows.length), ...rows.flat().map(u32));

const matrix = (a, b, c, d) =>
  concat(i32(a), i32(b), zeros(4), i32(c), i32(d), zeros(4), zeros(8), u32(0x40000000));
const tkhd = (rotation = [0x10000, 0, 0, 0x10000]) =>
  fullBox(
    'tkhd',
    zeros(20),
    zeros(8),
    zeros(8),
    matrix(...rotation),
    u32(640 << 16),
    u32(360 << 16)
  );

const sampleEntry = (type, config) =>
  box(type, zeros(6), u16(1), zeros(16), u16(640), u16(360), zeros(50), config);

const avcC = box('avcC', u8(1, 0x64, 0x00, 0x1f, 0xff, 0xe0));

/**
 * Five samples of 10, 20, 30, 40, 50 bytes: the first three in a chunk at
 * 100, the other two in a chunk at 1000. Keyframes: samples 1 and 4.
 */
function movie({ entry = sampleEntry('avc1', avcC), rotation, edit, ctts = true, sizes } = {}) {
  const sampleSizes = sizes ?? [10, 20, 30, 40, 50];
  const stbl = box(
    'stbl',
    fullBox('stsd', u32(1), entry),
    table('stts', [[sampleSizes.length, 100]]),
    ctts
      ? table('ctts', [
          [1, 200],
          [sampleSizes.length - 1, 100]
        ])
      : zeros(0),
    table('stss', [[1], [4]]),
    fullBox('stsz', u32(0), u32(sampleSizes.length), ...sampleSizes.map(u32)),
    table('stsc', [
      [1, 3, 1],
      [2, 2, 1]
    ]),
    table('stco', [[100], [1000]])
  );
  const mdia = box(
    'mdia',
    fullBox('mdhd', zeros(8), u32(1000), u32(5000), zeros(4)),
    fullBox('hdlr', zeros(4), ascii('vide'), zeros(12), u8(0)),
    box('minf', stbl)
  );
  const edts = edit === undefined ? zeros(0) : box('edts', table('elst', [[5000, edit, 0x10000]]));
  const trak = box('trak', tkhd(rotation), edts, mdia);
  const soundTrak = box(
    'trak',
    box('mdia', fullBox('hdlr', zeros(4), ascii('soun'), zeros(12), u8(0)))
  );

  // moov after mdat, as most cameras write it
  return new Blob([
    box('ftyp', ascii('isom'), zeros(4)),
    box('mdat', zeros(2000)),
    box('moov', soundTrak, trak)
  ]);
}

describe('readMp4Track', () => {
  it('reads the sample table of the first video track', async () => {
    const track = await readMp4Track(movie());

    expect(track.codec).toBe('avc1.64001f');
    expect(Array.from(track.description)).toEqual([1, 0x64, 0x00, 0x1f, 0xff, 0xe0]);
    expect(track).toMatchObject({ codedWidth: 640, codedHeight: 360, rotation: 0 });
    expect(track.samples.map(s => s.offset)).toEqual([100, 110, 130, 1000, 1040]);
    expect(track.samples.map(s => s.size)).toEqual([10, 20, 30, 40, 50]);
    expect(track.samples.map(s => s.key)).toEqual([true, false, false, true, false]);
    // decode times 0, 100, 200... plus the composition offsets, in a 1000 Hz timescale
    expect(track.samples.map(s => s.time)).toEqual([0.2, 0.2, 0.3, 0.4, 0.5]);
  });

  it('shifts times by the edit list', async () => {
    const track = await readMp4Track(movie({ edit: 200 }));

    expect(track.samples.map(s => s.time)).toEqual([0, 0, 0.1, 0.2, 0.3]);
  });

  it('uses decode times without composition offsets', async () => {
    const track = await readMp4Track(movie({ ctts: false }));

    expect(track.samples.map(s => s.time)).toEqual([0, 0.1, 0.2, 0.3, 0.4]);
  });

  it.each([
    [[0, 0x10000, -0x10000, 0], 90],
    [[-0x10000, 0, 0, -0x10000], 180],
    [[0, -0x10000, 0x10000, 0], 270]
  ])('reads the rotation of matrix %j', async (rotation, degrees) => {
    expect((await readMp4Track(movie({ rotation }))).rotation).toBe(degrees);
  });

  it.each([
    [
      'hvc1',
      box('hvcC', u8(1, 0x01), u32(0x60000000), u8(0x90, 0, 0, 0, 0, 0), u8(90)),
      'hvc1.1.6.L90.90'
    ],
    ['vp09', fullBox('vpcC', u8(0, 21, 0x80, 1, 1, 1), u16(0)), 'vp09.00.21.08'],
    ['av01', box('av1C', u8(0x81, 0x01, 0x0c, 0)), 'av01.0.01M.08'],
    ['av01', box('av1C', u8(0x81, 0x28, 0xc0, 0)), 'av01.1.08H.10']
  ])('builds the codec string of %s', async (type, config, codec) => {
    const track = await readMp4Track(movie({ entry: sampleEntry(type, config) }));

    expect(track.codec).toBe(codec);
  });

  it('returns null for unsupported codecs', async () => {
    expect(
      await readMp4Track(movie({ entry: sampleEntry('mp4v', box('esds', zeros(4))) }))
    ).toBeNull();
  });

  it('returns null without samples, as the empty moov of fragmented files', async () => {
    expect(await readMp4Track(movie({ sizes: [] }))).toBeNull();
  });

  it('stops at the sample count when stts claims billions of samples', async () => {
    const started = performance.now();
    const broken = new Uint8Array(await movie({ ctts: false }).arrayBuffer());
    const stts = broken.findIndex(
      (_, i) => String.fromCharCode(...broken.subarray(i, i + 4)) === 'stts'
    );
    new DataView(broken.buffer).setUint32(stts + 12, 0xffffffff);

    expect(await readMp4Track(new Blob([broken]))).toBeNull();
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('returns null for files without moov or truncated', async () => {
    expect(
      await readMp4Track(new Blob([box('ftyp', ascii('isom')), box('mdat', zeros(10))]))
    ).toBeNull();
    expect(await readMp4Track(new Blob([zeros(3)]))).toBeNull();

    const whole = new Uint8Array(await movie().arrayBuffer());
    expect(await readMp4Track(new Blob([whole.slice(0, whole.length - 40)]))).toBeNull();
  });
});
