// @ts-check

/**
 * WaveformPeaks - stores the min/max peaks of each audio file (original or derived),
 * so waveforms are drawn without decoding the file again.
 *
 * Peaks are made by the import, in its pass over the audio (ADR 016). When missing they are
 * rebuilt without decoding: from a buffer already in memory (saveFromBuffer) or from the
 * conformed copy (ensure), one file at a time to bound memory.
 */

import IndexedDB, { STORES } from './IndexedDB';
import { computePeaks, computePeaksFromBuffer } from '../../lib/audio/peaks';

/** @typedef {import('../../lib/audio/peaks').Peaks} Peaks */

const MEMORY_LIMIT = 32;

/** @type {Map<string, Peaks>} recently used peaks, oldest first */
const memory = new Map();

/** @type {Map<string, Promise<Peaks | null>>} */
const inFlight = new Map();

/** @type {Promise<unknown>} one conformed copy read at a time */
let readQueue = Promise.resolve();

const keyFor = (uuid, id) => `${uuid}:${id}`;
const db = () => IndexedDB.getInstance();

/**
 * @param {string} key
 * @param {Peaks} peaks
 */
function remember(key, peaks) {
  memory.delete(key);
  memory.set(key, peaks);

  if (memory.size > MEMORY_LIMIT) {
    memory.delete(memory.keys().next().value);
  }
}

/**
 * @param {string} uuid
 * @param {string} id
 * @param {Peaks} peaks
 * @returns {Promise<Peaks>}
 */
async function persist(uuid, id, peaks) {
  const key = keyFor(uuid, id);
  remember(key, peaks);

  try {
    await db().put(STORES.WAVEFORM_PEAKS, {
      key,
      workspaceUuid: uuid,
      id,
      sampleRate: peaks.sampleRate,
      length: peaks.length,
      bucket: peaks.bucket,
      channels: peaks.channels,
      data: peaks.data,
      updatedAt: Date.now()
    });
  } catch (error) {
    console.warn('[WaveformPeaks] Failed to store peaks:', error?.message);
  }

  return peaks;
}

/**
 * Stored peaks of a file, or null.
 * @param {string} uuid
 * @param {string} id
 * @returns {Promise<Peaks | null>}
 */
export async function get(uuid, id) {
  const key = keyFor(uuid, id);
  const cached = memory.get(key);

  if (cached) {
    remember(key, cached);

    return cached;
  }

  try {
    const record = await db().get(STORES.WAVEFORM_PEAKS, key);

    // Records without `channels` merged all channels into one: rebuilt per channel
    if (!record?.data || !record.channels) {
      return null;
    }

    const peaks = {
      sampleRate: record.sampleRate,
      length: record.length,
      bucket: record.bucket,
      channels: record.channels,
      data: record.data
    };
    remember(key, peaks);

    return peaks;
  } catch {
    return null;
  }
}

/**
 * Store the peaks of an already decoded file, unless they are stored already.
 * @param {string} uuid
 * @param {string} id
 * @param {AudioBuffer} audioBuffer - the whole file, not a cropped part
 * @returns {Promise<Peaks | null>}
 */
export function saveFromBuffer(uuid, id, audioBuffer) {
  const key = keyFor(uuid, id);
  const running = inFlight.get(key);

  if (running) {
    return running;
  }

  const job = (async () => {
    const stored = await get(uuid, id);

    if (stored) {
      return stored;
    }

    return persist(uuid, id, await computePeaksFromBuffer(audioBuffer));
  })().finally(() => inFlight.delete(key));

  inFlight.set(key, job);

  return job;
}

/**
 * Store the peaks the import made
 * @param {string} uuid
 * @param {string} id
 * @param {Peaks} peaks
 */
export const save = (uuid, id, peaks) => persist(uuid, id, peaks);

/**
 * Peaks of a file, read from its conformed copy once when they are missing; none for an audio
 * not moved to it yet
 * @param {string} uuid
 * @param {string} id
 * @param {() => Promise<{ sampleRate: number, channels: Float32Array[] } | null>} readAudio
 * @returns {Promise<Peaks | null>}
 */
export function ensure(uuid, id, readAudio) {
  const key = keyFor(uuid, id);
  const running = inFlight.get(key);

  if (running) {
    return running;
  }

  const job = (async () => {
    const stored = await get(uuid, id);

    if (stored) {
      return stored;
    }

    const read = readQueue.then(async () => {
      const audio = await readAudio();

      if (!audio) {
        return null;
      }

      const { channels, sampleRate } = audio;
      return persist(uuid, id, computePeaks(channels, channels[0].length, sampleRate));
    });
    readQueue = read.catch(() => {});

    return read;
  })().finally(() => inFlight.delete(key));

  inFlight.set(key, job);

  return job;
}

/**
 * Forget the peaks of a deleted file.
 * @param {string} uuid
 * @param {string} id
 */
export async function remove(uuid, id) {
  const key = keyFor(uuid, id);
  memory.delete(key);
  await db().delete(STORES.WAVEFORM_PEAKS, key);
}

/** Clear the in-memory cache (tests). */
export function clearMemory() {
  memory.clear();
  inFlight.clear();
  readQueue = Promise.resolve();
}
