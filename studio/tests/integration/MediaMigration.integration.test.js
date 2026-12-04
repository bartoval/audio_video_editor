/**
 * Audio kept as before stage 2b (a blob in its record) moving to its files (ADR 016), in a real
 * browser: it plays as before, aligned; a stop at any step leaves it playable and the next start
 * resumes; a full disk deletes nothing and says so; a failure leaves that audio as it was.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import IndexedDB, { STORES } from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import * as MediaFiles from '../../src/services/local/MediaFiles';
import * as MediaMigration from '../../src/services/local/MediaMigration';
import * as WaveformPeaks from '../../src/services/local/WaveformPeaks';
import { SimulatedCrash } from '../../src/services/local/MediaImport';
import BufferLoader from '../../src/services/local/BufferLoader';
import * as Workspace from '../../src/services/workspace';
import { audioBufferToWavBlob } from '../../src/lib/audio/utils/AudioBufferSerializer';
import mp3 from '../fixtures/audio/source.mp3?url';
import ogg from '../fixtures/audio/source.ogg?url';

const UUID = 'media-migration-test';

/** An audio stored as before this stage: its blob in its record */
const legacy = async (blob, id, kind = 'audio') => {
  await LocalMedia.store(
    UUID,
    id,
    blob,
    { id, name: id, filename: id, format: id.split('.').pop() },
    kind
  );
  return id;
};
const fetched = async url => (await fetch(url)).blob();

/** A render as they were stored: a float WAV at the project's rate */
const renderWav = () => {
  const buffer = new AudioBuffer({ length: 24000, numberOfChannels: 2, sampleRate: 48000 });
  buffer.getChannelData(0).forEach((_, i, data) => (data[i] = 0.3 * Math.sin(i / 7)));
  return audioBufferToWavBlob(buffer);
};

/** The lag of `b` against `a` with the highest correlation, within ±range frames */
const bestLag = (a, b, range = 2000) => {
  let best = { lag: 0, score: -Infinity };
  for (let lag = -range; lag <= range; lag++) {
    let score = 0;
    for (let i = 9600; i < 9600 + 16384; i++) score += a[i] * (b[i + lag] ?? 0);
    if (score > best.score) best = { lag, score };
  }
  return best.lag;
};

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

beforeEach(async () => {
  Workspace.init(UUID);
  await IndexedDB.init();
  for (const record of await LocalMedia.list(UUID)) await LocalMedia.remove(UUID, record.id);
  // What other tests left as before is moved now, so each test here moves its own
  await MediaMigration.migrate();
});

describe('moving audio kept as before to its files', () => {
  it('moves it, and it plays as before: aligned, the same length, the same sound', async () => {
    const ids = [
      await legacy(await fetched(mp3), 'song.mp3'),
      await legacy(await fetched(ogg), 'song.ogg'),
      await legacy(renderWav(), 'render', 'derived')
    ];
    const loader = new BufferLoader();
    const before = await Promise.all(ids.map(id => loader.loadFromCache(id)));

    const state = await MediaMigration.migrate();

    // Only this test's audio: other tests leave records that are not audio, which stay as they are
    expect(state.failed.filter(({ id }) => ids.includes(id))).toEqual([]);
    expect(state).toMatchObject({ diskFull: false, running: false });
    expect(state.done).toBe(state.total);
    for (const [index, id] of ids.entries()) {
      const record = await LocalMedia.audioRecord(UUID, id);
      expect(record.blob).toBeUndefined();
      expect(record.media.original).toBe(record.kind === 'audio');
      expect((await WaveformPeaks.get(UUID, id))?.length).toBe(record.media.frames);

      const after = await loader.loadFromCache(id);
      const [old, now] = [before[index].getChannelData(0), after.getChannelData(0)];
      expect(Math.abs(after.length - before[index].length)).toBeLessThanOrEqual(1);
      expect(bestLag(old, now)).toBe(0);
      // The same sound: what differs is the resampler (ours now, the browser's before)
      let difference = 0;
      let power = 0;
      for (let i = 0; i < Math.min(old.length, now.length); i++) {
        difference += (old[i] - now[i]) ** 2;
        power += old[i] ** 2;
      }
      expect(10 * Math.log10(difference / power)).toBeLessThan(-40);
    }
    expect(await recordsHaveFiles()).toBe(true);
  }, 30000);

  const STEPS = ['folder', 'original', 'verified', 'conforming', 'conformed', 'peaks', 'record'];

  it.each(STEPS)(
    'stopped after "%s" and restarted: it still plays, and the move resumes',
    async step => {
      const id = await legacy(await fetched(mp3), 'stopped.mp3');

      await expect(
        MediaMigration.migrate({
          onStep: (current, name) => {
            if (current === id && name === step) throw new SimulatedCrash(name);
          }
        })
      ).rejects.toBeInstanceOf(SimulatedCrash);

      // The restart
      await LocalMedia.removeOrphans();
      const record = await LocalMedia.audioRecord(UUID, id);
      if (step === 'record') expect(record.blob).toBeUndefined();
      else expect(record.blob).toBeInstanceOf(Blob);
      expect(await new BufferLoader().loadFromCache(id)).not.toBeNull();
      expect(await recordsHaveFiles()).toBe(true);
      expect(await LocalMedia.removeOrphans()).toEqual({ folders: 0, peaks: 0 });

      // And the next start's move finishes it
      await MediaMigration.migrate();
      expect((await LocalMedia.audioRecord(UUID, id)).media).toBeTruthy();
    },
    30000
  );

  it('stops on a full disk: nothing deleted, every audio still plays, and it says so', async () => {
    const first = await legacy(await fetched(mp3), 'a-first.mp3');
    const second = await legacy(await fetched(ogg), 'b-second.ogg');

    const state = await MediaMigration.migrate({
      onStep: (id, name) => {
        if (id === first && name === 'conforming') {
          throw new DOMException('The quota has been exceeded', 'QuotaExceededError');
        }
      }
    });

    expect(state.diskFull).toBe(true);
    expect(state.done).toBeLessThan(state.total);
    for (const id of [first, second]) {
      expect((await LocalMedia.audioRecord(UUID, id)).blob).toBeInstanceOf(Blob);
      expect(await new BufferLoader().loadFromCache(id)).not.toBeNull();
    }
    // What could not be removed at once (a file still open) goes at the next start
    await LocalMedia.removeOrphans();
    expect(await recordsHaveFiles()).toBe(true);
    expect(await LocalMedia.removeOrphans()).toEqual({ folders: 0, peaks: 0 });
  }, 30000);

  it('leaves an audio it cannot move as it was, names it, and moves the others', async () => {
    const broken = await legacy(await fetched(mp3), 'a-broken.mp3');
    const fine = await legacy(await fetched(ogg), 'b-fine.ogg');

    const state = await MediaMigration.migrate({
      onStep: (id, name) => {
        if (id === broken && name === 'original') throw new Error('Unreadable');
      }
    });

    expect(state.failed.filter(({ id }) => [broken, fine].includes(id))).toEqual([
      { id: broken, name: broken, message: 'Unreadable' }
    ]);
    expect((await LocalMedia.audioRecord(UUID, broken)).blob).toBeInstanceOf(Blob);
    expect((await LocalMedia.audioRecord(UUID, fine)).media).toBeTruthy();
    await LocalMedia.removeOrphans();
    expect(await recordsHaveFiles()).toBe(true);
    expect(await LocalMedia.removeOrphans()).toEqual({ folders: 0, peaks: 0 });
  }, 30000);
});
