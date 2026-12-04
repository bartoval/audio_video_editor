/**
 * The import (ADR 016 stage 2b) in a real browser: the worker writes the original and the
 * conformed copy to OPFS, with their peaks, and the record comes last.
 * - Each format's fixture imports to the frames and duration expected of it.
 * - Crash safety: an import stopped at each of its steps, as a closed tab stops it, then the
 *   start's clean-up: no audio lost, no record without its files, nothing left over.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { decode, PROJECT_RATE } from '../../src/lib/audio/engine';
import IndexedDB, { STORES } from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import * as MediaFiles from '../../src/services/local/MediaFiles';
import * as WaveformPeaks from '../../src/services/local/WaveformPeaks';
import { SimulatedCrash } from '../../src/services/local/MediaImport';
import BufferLoader from '../../src/services/local/BufferLoader';
import { dropUnusedRenders } from '../../src/services/local/Renders';
import { createProject } from '../../src/project/model';
import * as Workspace from '../../src/services/workspace';
import mp3 from '../fixtures/audio/source.mp3?url';
import m4a from '../fixtures/audio/source.m4a?url';
import opus from '../fixtures/audio/source.opus?url';
import flac from '../fixtures/audio/source-24.flac?url';
import ogg from '../fixtures/audio/source.ogg?url';
import aac from '../fixtures/audio/source.aac?url';
import aiff from '../fixtures/audio/short-24.aiff?url';
import fl32 from '../fixtures/audio/short-fl32.aifc?url';

const UUID = 'media-import-test';

const fileOf = async (url, name) => new File([await (await fetch(url)).blob()], name);

/** A 16-bit WAV of a tone, `frames` long at `rate`, `channels` of it */
const wav = (frames, rate, channels) => {
  const data = new DataView(new ArrayBuffer(44 + frames * channels * 2));
  const text = (at, value) =>
    [...value].forEach((ch, k) => data.setUint8(at + k, ch.charCodeAt(0)));
  text(0, 'RIFF');
  data.setUint32(4, 36 + frames * channels * 2, true);
  text(8, 'WAVEfmt ');
  data.setUint32(16, 16, true);
  data.setUint16(20, 1, true);
  data.setUint16(22, channels, true);
  data.setUint32(24, rate, true);
  data.setUint32(28, rate * channels * 2, true);
  data.setUint16(32, channels * 2, true);
  data.setUint16(34, 16, true);
  text(36, 'data');
  data.setUint32(40, frames * channels * 2, true);
  for (let i = 0; i < frames * channels; i++) {
    data.setInt16(44 + i * 2, Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / rate)), true);
  }
  return new File([data.buffer], 'tone.wav', { type: 'audio/wav' });
};

const sha256 = async blob =>
  Array.from(
    new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer())),
    byte => byte.toString(16).padStart(2, '0')
  ).join('');

/** Whether an audio's folder is on this device */
const hasFolder = id =>
  MediaFiles.folder(UUID, id).then(
    () => true,
    () => false
  );

/** Every record's files are there: the conformed copy always, the original when it is kept */
const recordsHaveFiles = async () => {
  for (const record of await IndexedDB.getInstance().getByIndex(
    STORES.LOCAL_MEDIA,
    'workspaceUuid',
    UUID
  )) {
    if (!record.media) continue;
    const conformed = await MediaFiles.file(UUID, record.id, MediaFiles.CONFORMED);
    if (conformed.size !== record.media.conformedBytes) return false;
    if (record.media.original) await MediaFiles.file(UUID, record.id, MediaFiles.ORIGINAL);
  }
  return true;
};

/**
 * The clean-up a restart runs, once no audio is being written: other test files import into the
 * same origin meanwhile, and their files are not orphans until their records are written
 */
const cleanUp = async () => {
  for (;;) {
    const removed = await LocalMedia.removeOrphans();
    if (removed) return removed;
    await new Promise(resolve => setTimeout(resolve, 20));
  }
};

beforeAll(async () => {
  Workspace.init(UUID);
  await IndexedDB.init();
  for (const record of await LocalMedia.list(UUID)) await LocalMedia.remove(UUID, record.id);
});

describe('the import', () => {
  it.each([
    ['source.mp3', mp3, 72000, 'source'],
    ['source.m4a', m4a, 72000, 'source'],
    ['source.opus', opus, 72000, 'source'],
    ['source-24.flac', flac, 72000, 'source'],
    ['short-24.aiff', aiff, 4800, 'source'],
    ['short-fl32.aifc', fl32, 4800, 'source'],
    ['source.ogg', ogg, 72000, 'fallback'],
    ['source.aac', aac, null, 'fallback']
  ])(
    'imports %s to its frames and duration, its original kept as it was',
    async (name, url, frames, decoder) => {
      const file = await fileOf(url, name);
      const { file: id, metadata } = await LocalMedia.importAudio(file, UUID);
      const { media } = await LocalMedia.audioRecord(UUID, id);
      // Raw AAC as this browser decodes it today, to the frame of the rounding rule
      const expected = frames ?? (await decode(file)).length;

      expect(media.decoder).toBe(decoder);
      expect(Math.abs(media.frames - expected)).toBeLessThanOrEqual(frames === null ? 1 : 0);
      expect(metadata.duration).toBeCloseTo((media.frames / PROJECT_RATE) * 1000, 6);
      expect(media.conformedBytes).toBe(media.frames * media.channels * 4);
      expect(media.sha256).toBe(await sha256(file));
      expect(await sha256(await MediaFiles.file(UUID, id, MediaFiles.ORIGINAL))).toBe(media.sha256);
      expect((await WaveformPeaks.get(UUID, id))?.length).toBe(media.frames);

      // What the engines load: the conformed copy as it is, no decoding
      Workspace.init(UUID);
      const buffer = await new BufferLoader().loadRegion(id, 0, undefined);
      const [left] = await MediaFiles.readConformed(UUID, id, media.channels);
      expect(buffer.length).toBe(media.frames);
      expect(buffer.getChannelData(0)).toEqual(left);
    },
    30000
  );

  it('keeps an audio made here only conformed, every channel of it', async () => {
    const { file: id } = await LocalMedia.importAudio(
      wav(44100, 44100, 6),
      UUID,
      undefined,
      {},
      { keepOriginal: false }
    );
    const { media } = await LocalMedia.audioRecord(UUID, id);

    expect(media).toMatchObject({
      original: false,
      channels: 6,
      frames: 48000,
      originalBytes: null
    });
    await expect(MediaFiles.file(UUID, id, MediaFiles.ORIGINAL)).rejects.toThrow();
    // As a file: its conformed copy, as a WAV
    const asFile = await LocalMedia.audioFile(UUID, id);
    expect((await decode(asFile)).numberOfChannels).toBe(6);
  });

  it('reads a region alone from the conformed copy: the whole frames of its seconds', async () => {
    const { file: id } = await LocalMedia.importAudio(await fileOf(mp3, 'region.mp3'), UUID);
    const loader = new BufferLoader();
    const whole = await loader.loadRegion(id, 0, undefined);

    for (const [start, end] of [
      [0.5, 1.2],
      [0, 0.0001],
      [1.4, undefined]
    ]) {
      const region = await loader.loadRegion(id, start, end);
      // Its frames from the nearest one to its start to the nearest one to its end
      const first = Math.round(start * PROJECT_RATE);
      const last = end === undefined ? whole.length : Math.round(end * PROJECT_RATE);
      expect(region.length).toBe(last - first);
      expect(region.getChannelData(1)).toEqual(whole.getChannelData(1).subarray(first, last));
    }
  });

  it('keeps a render conformed only, and deletes its files with it when no clip plays it', async () => {
    const buffer = new AudioBuffer({
      length: 12000,
      numberOfChannels: 2,
      sampleRate: PROJECT_RATE
    });
    buffer.getChannelData(0).fill(0.25);
    await new BufferLoader().saveRender('render-a', buffer);
    const { media, kind } = await LocalMedia.audioRecord(UUID, 'render-a');

    expect(kind).toBe('derived');
    expect(media).toMatchObject({ original: false, frames: 12000, channels: 2 });
    expect(
      (await new BufferLoader().loadRegion('render-a', 0, undefined)).getChannelData(0)[100]
    ).toBe(0.25);

    await dropUnusedRenders(UUID, createProject());
    expect(await LocalMedia.audioRecord(UUID, 'render-a')).toBeNull();
    expect(await hasFolder('render-a')).toBe(false);
  });

  it('keeps every channel of a file of more than eight, each as it was', async () => {
    const file = wav(4800, PROJECT_RATE, 10);
    const { file: id } = await LocalMedia.importAudio(file, UUID);
    const { media } = await LocalMedia.audioRecord(UUID, id);
    const planes = await MediaFiles.readConformed(UUID, id, media.channels);
    const samples = new Int16Array(await file.slice(44).arrayBuffer());

    expect(media.channels).toBe(10);
    for (const c of [0, 7, 8, 9]) {
      expect(planes[c][1234]).toBe(samples[1234 * 10 + c] / 32768);
    }
  });

  it('refuses a file nothing decodes, and leaves nothing behind', async () => {
    const before = (await LocalMedia.list(UUID)).length;
    const junk = new File([new Uint8Array(4096).fill(7)], 'junk.mp3');

    await expect(LocalMedia.importAudio(junk, UUID)).rejects.toThrow('cannot decode');
    expect((await LocalMedia.list(UUID)).length).toBe(before);
    expect(await cleanUp()).toEqual({ folders: 0, peaks: 0 });
  });
});

describe('the import, stopped at each step as a closed tab stops it', () => {
  const STEPS = ['folder', 'original', 'verified', 'conforming', 'conformed', 'peaks', 'record'];

  it.each(STEPS)(
    'after "%s" and a restart: no audio lost, no record without files, nothing left',
    async step => {
      const kept = await LocalMedia.importAudio(wav(48000, 48000, 2), UUID);
      const ids = new Set((await LocalMedia.list(UUID)).map(record => record.id));
      let crashedId = null;

      await expect(
        LocalMedia.importAudio(
          wav(96000, 44100, 2),
          UUID,
          undefined,
          {},
          {
            onStep: name => {
              if (name === step) throw new SimulatedCrash(name);
            }
          }
        )
      ).rejects.toBeInstanceOf(SimulatedCrash);
      for (const record of await LocalMedia.list(UUID))
        if (!ids.has(record.id)) crashedId = record.id;

      // The restart
      await cleanUp();

      expect(await LocalMedia.audioRecord(UUID, kept.file)).not.toBeNull();
      expect(await recordsHaveFiles()).toBe(true);
      if (step === 'record') {
        // Its record was written: the audio is whole
        expect(crashedId).not.toBeNull();
        expect(await hasFolder(crashedId)).toBe(true);
      } else {
        expect(crashedId).toBeNull();
      }
      // Every folder has its record, every peaks row its audio
      expect(await cleanUp()).toEqual({ folders: 0, peaks: 0 });
    },
    30000
  );
});
