import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { mp3Length, mp4Duration, opusGranules } from '../containers';

const fixtures = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  ...Array(5).fill('..'),
  'tests',
  'fixtures',
  'audio'
);
const bytes = name => readFileSync(path.join(fixtures, name));
const fixture = name => new Blob([bytes(name)]);

describe("what containers say of an audio's true length", () => {
  it("reads an MP3's length from its LAME tag, also after an ID3 tag", async () => {
    expect(await mp3Length(fixture('source.mp3'))).toBe(66150);
    expect(await mp3Length(fixture('odd.mp3'))).toBe(66127);

    // ID3v2: 10 bytes of header, then 300 bytes of tag (its size in 7-bit bytes)
    const id3 = new Uint8Array(310);
    id3.set([0x49, 0x44, 0x33, 4, 0, 0, 0, 0, 2, 300 - 256]);
    expect(await mp3Length(new Blob([id3, bytes('source.mp3')]))).toBe(66150);
  });

  it('says nothing of an MP3 without a LAME tag, or of another file', async () => {
    expect(await mp3Length(fixture('noxing.mp3'))).toBeNull();
    expect(await mp3Length(fixture('source.m4a'))).toBeNull();
  });

  it("reads an MP4's length from its edit list, and nothing without one", async () => {
    expect((await mp4Duration(fixture('source.m4a'))) * 44100).toBeCloseTo(66150, 6);
    expect((await mp4Duration(fixture('odd.m4a'))) * 44100).toBeCloseTo(66127, 6);
    expect(await mp4Duration(fixture('noedit.m4a'))).toBeNull();
    expect(await mp4Duration(fixture('source.mp3'))).toBeNull();
  });

  it("reads an Ogg Opus stream's granules and pre-skip", async () => {
    expect(await opusGranules(fixture('source.opus'))).toEqual({
      start: 0,
      end: 72312,
      preSkip: 312
    });
    expect(await opusGranules(fixture('odd.opus'))).toEqual({ start: 0, end: 72287, preSkip: 312 });
    expect((await opusGranules(fixture('offset.opus'))).start).toBe(12000);
  });

  it('says nothing of an Ogg stream that is not Opus', async () => {
    expect(await opusGranules(fixture('source.ogg'))).toBeNull();
    expect(await opusGranules(fixture('source.mp3'))).toBeNull();
  });
});
