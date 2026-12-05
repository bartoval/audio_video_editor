import IndexedDB, { STORES } from './IndexedDB';
import * as MediaFiles from './MediaFiles';
import { CannotDecodeError, SimulatedCrash, writeMedia } from './MediaImport';
import * as WaveformPeaks from './WaveformPeaks';
import * as VideoThumbs from './VideoThumbs';
import { wavHeader } from './TempWav';
import { getUuid } from '../workspace';
import { formatTime } from '../../lib/utils/format';
import { PROJECT_RATE } from '../../lib/audio/engine';
import { LABEL } from '../../config/constants';

/**
 * @typedef {Object} MediaFacts - where an audio's files are and what they hold (ADR 016)
 * @property {boolean} original - the file as imported is kept
 * @property {number} channels
 * @property {number} frames - of the conformed copy
 * @property {number} rate - of the conformed copy, the project's
 * @property {number} sourceRate - the file's own
 * @property {number} sourceFrames
 * @property {string} codec
 * @property {'source' | 'fallback'} decoder - ours, or the browser's
 * @property {number | null} originalBytes
 * @property {number} conformedBytes
 * @property {string | null} sha256 - of the original
 */

const urls = new Map();
const keyFor = (uuid, id) => `${uuid}:${id}`;
const db = () => IndexedDB.getInstance();

export const list = uuid => db().getByIndex(STORES.LOCAL_MEDIA, 'workspaceUuid', uuid);
export const get = (uuid, id) => db().get(STORES.LOCAL_MEDIA, keyFor(uuid, id));
export const put = record => db().put(STORES.LOCAL_MEDIA, record);

export async function store(uuid, id, blob, metadata, kind = 'audio') {
  const record = {
    key: keyFor(uuid, id),
    workspaceUuid: uuid,
    id,
    blob,
    metadata,
    kind,
    updatedAt: Date.now()
  };
  await put(record);
  return record;
}

export async function audioRecord(uuid, id) {
  return (await get(uuid, id)) ?? null;
}

/** The project's video file on this device */
export async function videoFile(uuid = getUuid()) {
  const id = (await IndexedDB.getWorkspace(uuid))?.videoInfo?.localMediaId;
  const record = id ? await get(uuid, id) : null;
  if (!record?.blob) throw new Error('The video file is not on this device.');
  return record.blob;
}

/**
 * An audio as a file: the original as imported, else its conformed copy as a WAV; null when it
 * is not on this device
 * @param {string} uuid
 * @param {string} id
 * @returns {Promise<Blob | null>}
 */
export async function audioFile(uuid, id) {
  const record = await audioRecord(uuid, id);
  if (!record?.media) return null;
  return record.media.original
    ? MediaFiles.file(uuid, id, MediaFiles.ORIGINAL)
    : conformedWav(uuid, id, record.media);
}

/**
 * The conformed copy as a WAV file, without reading it: a header before the file
 * @param {string} uuid
 * @param {string} id
 * @param {MediaFacts} media
 */
const conformedWav = async (uuid, id, media) =>
  new Blob(
    [
      wavHeader(media.frames, media.channels, media.rate),
      await MediaFiles.file(uuid, id, MediaFiles.CONFORMED)
    ],
    { type: 'audio/wav' }
  );

/**
 * An audio as a WAV at the project's rate: its conformed copy under a header
 * @param {string} uuid
 * @param {string} id
 */
export async function audioWav(uuid, id) {
  const media = (await audioRecord(uuid, id))?.media;
  if (!media) throw new Error(LABEL.AUDIO_MISSING);
  return conformedWav(uuid, id, media);
}

/**
 * An audio's conformed samples, read without decoding; null for one not on this device
 * @param {string} uuid
 * @param {string} id
 * @returns {Promise<{ sampleRate: number, channels: Float32Array[] } | null>}
 */
export async function conformedAudio(uuid, id) {
  const media = (await audioRecord(uuid, id))?.media;
  if (!media) return null;
  return {
    sampleRate: media.rate,
    channels: await MediaFiles.readConformed(uuid, id, media.channels)
  };
}

export async function audioUrl(id) {
  const uuid = getUuid();
  const key = keyFor(uuid, id);
  if (!urls.has(key)) {
    const file = await audioFile(uuid, id);
    if (!file) throw new Error(LABEL.AUDIO_MISSING);
    urls.set(key, URL.createObjectURL(file));
  }
  return urls.get(key);
}

/** The record first, then its files: a record never points at missing files */
export async function remove(uuid, id) {
  const key = keyFor(uuid, id);
  await db().delete(STORES.LOCAL_MEDIA, key);
  if (urls.has(key)) {
    URL.revokeObjectURL(urls.get(key));
    urls.delete(key);
  }
  await MediaFiles.remove(uuid, id).catch(() => {});
  await WaveformPeaks.remove(uuid, id).catch(() => {});
  await VideoThumbs.remove(uuid, id).catch(() => {});
}

/**
 * What a crash or a full disk left: audio folders and waveform peaks without a record. Run when
 * the app starts. Skipped while audio is being written, here or in another tab: until its record
 * is written, its files and peaks are not orphans.
 * @returns {Promise<{ folders: number, peaks: number } | null>} null: skipped
 */
export function removeOrphans() {
  return navigator.locks.request(MediaFiles.WRITE_LOCK, { ifAvailable: true }, async lock => {
    if (!lock) return null;
    const records = await db().getAll(STORES.LOCAL_MEDIA);
    const known = new Set(records.map(record => record.key));
    const folders = await MediaFiles.removeOrphans((uuid, id) => known.has(keyFor(uuid, id)));
    let peaks = 0;
    for (const record of await db().getAll(STORES.WAVEFORM_PEAKS)) {
      if (known.has(record.key)) continue;
      await WaveformPeaks.remove(record.workspaceUuid, record.id);
      peaks++;
    }
    return { folders, peaks };
  });
}

/**
 * Run `write` holding the write lock shared, as every writer of audio does: from its first file
 * to its record, the clean-up of orphans waits
 * @template T
 * @param {() => Promise<T>} write
 * @returns {Promise<T>}
 */
const writing = write => navigator.locks.request(MediaFiles.WRITE_LOCK, { mode: 'shared' }, write);

/**
 * The record of an audio whose files are written: written last, it makes them count
 * @param {{ uuid: string, id: string, kind: 'audio' | 'derived', metadata: object, media: MediaFacts }} record
 */
export const putConformed = ({ uuid, id, kind, metadata, media }) =>
  put({
    key: keyFor(uuid, id),
    workspaceUuid: uuid,
    id,
    metadata,
    kind,
    media,
    updatedAt: Date.now()
  });

/**
 * Store audio made here (a render) kept conformed only, under its id: the files, then its record;
 * a failure leaves nothing behind
 * @param {string} uuid
 * @param {string} id
 * @param {Blob} file - a WAV of it
 * @param {{ kind: 'audio' | 'derived', metadata: object }} record
 */
export function storeConformed(uuid, id, file, { kind, metadata }) {
  return writing(async () => {
    try {
      const files = await writeMedia({ file, uuid, id, keepOriginal: false });
      await WaveformPeaks.save(uuid, id, files.peaks);
      await putConformed({ uuid, id, kind, metadata, media: mediaFacts(files, false) });
    } catch (error) {
      await MediaFiles.remove(uuid, id).catch(() => {});
      await WaveformPeaks.remove(uuid, id).catch(() => {});
      throw error;
    }
  });
}

/**
 * The bytes a media record keeps on this device: a video's blob, or an audio's files (the
 * original and the conformed copy, ADR 016)
 * @param {{ blob?: Blob, media?: MediaFacts }} record
 */
export const recordBytes = ({ blob, media }) =>
  (blob?.size ?? 0) + (media?.originalBytes ?? 0) + (media?.conformedBytes ?? 0);

/**
 * What a record keeps of the files the worker wrote
 * @param {import('./MediaImport').ConformedFiles} files
 * @param {boolean} original
 * @returns {MediaFacts}
 */
export const mediaFacts = (files, original) => ({
  original,
  channels: files.channels,
  frames: files.frames,
  rate: PROJECT_RATE,
  sourceRate: files.sourceRate,
  sourceFrames: files.sourceFrames,
  codec: files.codec,
  decoder: files.decoder,
  originalBytes: files.originalBytes,
  conformedBytes: files.conformedBytes,
  sha256: files.sha256
});

export async function library(uuid = getUuid()) {
  const items = {};
  for (const record of await list(uuid)) {
    if (record.kind === 'audio') items[record.id] = record.metadata;
  }
  return items;
}

/**
 * Store an audio file in the project's library (ADR 016): the original as imported (unless told
 * not to keep it) and its conformed copy, written by the worker, with its waveform peaks; its
 * record last. A failure leaves nothing behind; a crash leaves files the next start removes.
 * @param {File} file
 * @param {string} [uuid] - the project, the open one unless given
 * @param {(stage: string) => void} [onStage]
 * @param {Record<string, string>} [facts] - kept with the file, e.g. which stem of which audio it is
 * @param {{ keepOriginal?: boolean, onStep?: (step: string) => void }} [options] - keepOriginal:
 *   false for audio made here (stems), kept conformed only; onStep: after each step (tests)
 */
export function importAudio(
  file,
  uuid = getUuid(),
  onStage = () => {},
  facts = {},
  { keepOriginal = true, onStep } = {}
) {
  const extension = file.name.split('.').pop().toLowerCase();
  const id = `${crypto.randomUUID()}.${extension}`;
  const cannotDecode = () =>
    new Error(`The browser cannot decode "${file.name}". Import a supported audio format.`);

  return writing(async () => {
    try {
      onStage('decoding');
      let files;
      try {
        files = await writeMedia({ file, uuid, id, keepOriginal, onStep });
      } catch (error) {
        throw error instanceof CannotDecodeError ? cannotDecode() : error;
      }
      if (!files.frames) throw cannotDecode();

      onStage('saving');
      await WaveformPeaks.save(uuid, id, files.peaks);
      onStep?.('peaks');
      const duration = files.frames / PROJECT_RATE;
      const metadata = {
        id,
        name: file.name.replace(/\.[^.]+$/, ''),
        duration: duration * 1000,
        durationFormatted: formatTime(duration, { decimals: 3 }),
        channels: files.channels,
        sampleRate: files.sourceRate,
        format: extension,
        fileSize: file.size,
        createdAt: new Date().toISOString(),
        ...facts
      };
      await putConformed({
        uuid,
        id,
        kind: 'audio',
        metadata: { ...metadata, filename: file.name },
        media: mediaFacts(files, keepOriginal)
      });
      onStep?.('record');
      return { status: 'complete', file: id, metadata };
    } catch (error) {
      // A crash cleans nothing: the next start does
      if (!(error instanceof SimulatedCrash)) {
        await MediaFiles.remove(uuid, id).catch(() => {});
        await WaveformPeaks.remove(uuid, id).catch(() => {});
      }
      throw error;
    }
  });
}

export async function importVideo(file, uuid = getUuid()) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(file);
  let metadata;
  try {
    metadata = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Video metadata timed out')), 15000);
      video.onloadedmetadata = () => {
        clearTimeout(timeout);
        if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth) {
          reject(new Error('Unsupported video duration or dimensions'));
          return;
        }
        resolve({
          duration: video.duration * 1000,
          displayAspectRatio: `${video.videoWidth}:${video.videoHeight}`,
          isMuteVideo: true
        });
      };
      video.onerror = () => {
        clearTimeout(timeout);
        reject(new Error('The browser cannot play this video format.'));
      };
      video.preload = 'metadata';
      video.src = url;
    });
  } finally {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  }
  const id = `${crypto.randomUUID()}.${file.name.split('.').pop().toLowerCase()}`;
  const info = { ...metadata, name: file.name, localMediaId: id };
  await store(uuid, id, file, { filename: file.name, ...metadata }, 'video');
  const previous = await IndexedDB.getWorkspace(uuid);
  await IndexedDB.saveWorkspace(uuid, { videoInfo: info });
  if (previous?.videoInfo?.localMediaId) await remove(uuid, previous.videoInfo.localMediaId);
  return info;
}
