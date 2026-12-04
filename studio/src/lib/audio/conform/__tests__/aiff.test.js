import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { isAiff, readAiff } from '../aiff';
import { RATE, source } from '../../../../../tests/fixtures/audio/source.mjs';

const fixtures = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
  '..',
  '..',
  'tests',
  'fixtures',
  'audio'
);
const fixture = name => new Blob([readFileSync(path.join(fixtures, name))]);

/** Every piece of a read, joined per channel */
const read = async blob => {
  const pieces = [];
  const result = await readAiff(blob, planes => pieces.push(planes));
  const channels = Array.from({ length: result.channels }, (_, c) => {
    const out = new Float32Array(pieces.reduce((sum, planes) => sum + planes[c].length, 0));
    pieces.reduce((at, planes) => (out.set(planes[c], at), at + planes[c].length), 0);
    return out;
  });
  return { ...result, data: channels, pieces: pieces.length };
};

/** An AIFF or AIFF-C file of our own: chunks in the given order, each padded to an even size */
const aiff = ({
  type = null,
  bits,
  channels,
  frames,
  rate = 44100,
  offset = 0,
  ssndFirst = false
}) => {
  const be = (bytes, value, at, size) => {
    for (let k = 0; k < size; k++) bytes[at + k] = (value >>> (8 * (size - 1 - k))) & 255;
  };
  const text = (bytes, at, value) =>
    [...value].forEach((ch, k) => (bytes[at + k] = ch.charCodeAt(0)));
  const commSize = type ? 24 : 18;
  const comm = new Uint8Array(8 + commSize);
  text(comm, 0, 'COMM');
  be(comm, commSize, 4, 4);
  be(comm, channels, 8, 2);
  be(comm, frames, 10, 4);
  be(comm, bits, 14, 2);
  const exponent = Math.floor(Math.log2(rate));
  be(comm, 16383 + exponent, 16, 2);
  be(comm, Math.round(rate * 2 ** (31 - exponent)), 18, 4);
  if (type) {
    text(comm, 26, type);
    // An empty Pascal string, padded
    comm[30] = 0;
    comm[31] = 0;
  }
  const dataBytes = frames * channels * (bits / 8);
  const ssndSize = 8 + offset + dataBytes;
  const ssnd = new Uint8Array(8 + ssndSize + (ssndSize % 2));
  text(ssnd, 0, 'SSND');
  be(ssnd, ssndSize, 4, 4);
  be(ssnd, offset, 8, 4);
  const chunks = ssndFirst ? [ssnd, comm] : [comm, ssnd];
  const form = new Uint8Array(12 + chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  text(form, 0, 'FORM');
  be(form, form.length - 8, 4, 4);
  text(form, 8, type ? 'AIFC' : 'AIFF');
  chunks.reduce((at, chunk) => (form.set(chunk, at), at + chunk.length), 12);
  const dataAt = 12 + (ssndFirst ? 0 : comm.length) + 16 + offset;
  return { form, dataAt };
};

describe('AIFF', () => {
  it('knows an AIFF or AIFF-C file from its first bytes', async () => {
    expect(await isAiff(fixture('short-16.aiff'))).toBe(true);
    expect(await isAiff(fixture('short-sowt.aifc'))).toBe(true);
    expect(await isAiff(fixture('source.mp3'))).toBe(false);
    expect(await isAiff(new Blob([]))).toBe(false);
  });

  it.each([
    ['short-8.aiff', 8],
    ['short-16.aiff', 16],
    ['short-24.aiff', 24],
    ['short-32.aiff', 32],
    ['short-sowt.aifc', 16]
  ])("reads FFmpeg's %s as the source, within one step of its %i bits", async (name, bits) => {
    const { sampleRate, channels, frames, data } = await read(fixture(name));
    const expected = source();

    expect({ sampleRate, channels, frames }).toEqual({
      sampleRate: RATE,
      channels: 2,
      frames: 4410
    });
    const step = 2 / 2 ** bits;
    for (let i = 0; i < frames; i++) {
      for (let c = 0; c < 2; c++) {
        expect(Math.abs(data[c][i] - expected[i * 2 + c])).toBeLessThanOrEqual(step);
      }
    }
  });

  it("reads FFmpeg's float AIFF-C (fl32) as the source, exactly", async () => {
    const { data, frames } = await read(fixture('short-fl32.aifc'));
    const expected = source();
    for (let i = 0; i < frames; i++) {
      expect(data[0][i]).toBe(expected[i * 2]);
      expect(data[1][i]).toBe(expected[i * 2 + 1]);
    }
  });

  it('rejects an encoding it does not read, and says which', async () => {
    await expect(read(fixture('short-ulaw.aifc'))).rejects.toThrow(/ulaw/);
  });

  it('reads the extremes of 24-bit samples, little-endian ones and an SSND offset', async () => {
    const values = [-8388608, -1, 0, 1, 8388607];
    for (const [type, littleEndian] of [
      [null, false],
      ['sowt', true]
    ]) {
      const { form, dataAt } = aiff({
        type,
        bits: 24,
        channels: 1,
        frames: values.length,
        offset: 6
      });
      values.forEach((value, i) => {
        const bytes = [(value >> 16) & 255, (value >> 8) & 255, value & 255];
        (littleEndian ? bytes.reverse() : bytes).forEach(
          (byte, k) => (form[dataAt + i * 3 + k] = byte)
        );
      });
      const { data } = await read(new Blob([form]));
      expect([...data[0]]).toEqual(values.map(value => value / 8388608));
    }
  });

  it('finds COMM after SSND, steps over odd chunks, and reads a long file in pieces', async () => {
    const frames = 70001;
    const { form, dataAt } = aiff({ bits: 8, channels: 1, frames, rate: 22050, ssndFirst: true });
    for (let i = 0; i < frames; i++) form[dataAt + i] = (i % 256) - 128 + 256 * (i % 256 < 128);
    const { data, sampleRate, pieces } = await read(new Blob([form]));

    expect(sampleRate).toBe(22050);
    expect(pieces).toBe(2);
    expect(data[0].length).toBe(frames);
    expect(data[0][130]).toBe(((130 % 256) - 128) / 128);
  });
});
