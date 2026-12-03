import IndexedDB, { STORES } from './IndexedDB';
import * as WaveformPeaks from './WaveformPeaks';
import * as VideoThumbs from './VideoThumbs';
import { getUuid } from '../workspace';
import { formatDuration } from '../../lib/utils/format';
import { LABEL } from '../../config/constants';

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

export async function audioUrl(id) {
  const uuid = getUuid();
  const record = await audioRecord(uuid, id);
  if (!record?.blob) throw new Error(LABEL.AUDIO_MISSING);
  const key = keyFor(uuid, id);
  if (!urls.has(key)) urls.set(key, URL.createObjectURL(record.blob));
  return urls.get(key);
}

export async function remove(uuid, id) {
  const key = keyFor(uuid, id);
  await db().delete(STORES.LOCAL_MEDIA, key);
  if (urls.has(key)) {
    URL.revokeObjectURL(urls.get(key));
    urls.delete(key);
  }
  await WaveformPeaks.remove(uuid, id).catch(() => {});
  await VideoThumbs.remove(uuid, id).catch(() => {});
}

export async function library(uuid = getUuid()) {
  const items = {};
  for (const record of await list(uuid)) {
    if (record.kind === 'audio') items[record.id] = record.metadata;
  }
  return items;
}

async function readAudioDuration(file) {
  const audio = document.createElement('audio');
  const url = URL.createObjectURL(file);
  let timeout;
  try {
    return await new Promise((resolve, reject) => {
      timeout = setTimeout(() => reject(new Error('Audio metadata timed out')), 15000);
      audio.onloadedmetadata = () => {
        if (Number.isFinite(audio.duration) && audio.duration > 0) resolve(audio.duration);
        else reject(new Error('Audio duration is unavailable'));
      };
      audio.onerror = () => reject(new Error('Audio metadata is unavailable'));
      audio.preload = 'metadata';
      audio.src = url;
    });
  } finally {
    clearTimeout(timeout);
    audio.onloadedmetadata = null;
    audio.onerror = null;
    audio.removeAttribute('src');
    audio.load();
    URL.revokeObjectURL(url);
  }
}

/**
 * Store an audio file in the project's library
 * @param {File} file
 * @param {string} [uuid] - the project, the open one unless given
 * @param {(stage: string) => void} [onStage]
 * @param {Record<string, string>} [facts] - kept with the file, e.g. which stem of which audio it is
 */
export async function importAudio(file, uuid = getUuid(), onStage = () => {}, facts = {}) {
  onStage('reading');
  let duration;
  let details = {};
  try {
    // Read container metadata without allocating PCM for the entire song.
    duration = await readAudioDuration(file);
  } catch {
    // Preserve support for files Web Audio can decode but the media element cannot inspect.
    onStage('decoding');
    const context = new AudioContext();
    try {
      const buffer = await context.decodeAudioData(await file.arrayBuffer());
      duration = buffer.duration;
      details = { channels: buffer.numberOfChannels, sampleRate: buffer.sampleRate };
    } catch {
      throw new Error(`The browser cannot decode "${file.name}". Import a supported audio format.`);
    } finally {
      await context.close();
    }
  }
  const extension = file.name.split('.').pop().toLowerCase();
  const id = `${crypto.randomUUID()}.${extension}`;
  const metadata = {
    id,
    name: file.name.replace(/\.[^.]+$/, ''),
    duration: duration * 1000,
    durationFormatted: formatDuration(duration),
    ...details,
    format: extension,
    fileSize: file.size,
    createdAt: new Date().toISOString(),
    ...facts
  };
  onStage('saving');
  await store(uuid, id, file, { ...metadata, filename: file.name });
  // Prepare the waveform in the background: the import does not wait for the decode,
  // and the library and timeline can draw it without decoding again.
  WaveformPeaks.ensure(uuid, id, () => file).catch(error => {
    console.warn('[LocalMedia] Waveform peaks not prepared:', error?.message);
  });
  return { status: 'complete', file: id, metadata };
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
