// @ts-check

/**
 * Audio kept as before ADR 016's stage 2b, a blob in its IndexedDB record, moved to its files:
 * in the background, one audio at a time, each whole or not at all, so a stop anywhere resumes
 * at the next start. For each: the original written to OPFS and read back (length and SHA-256,
 * by the worker), the conformed copy and its peaks made, then the record rewritten without its
 * blob: the blob goes only with that write. A failure leaves the blob where it was and is
 * reported; a full disk stops the move, nothing deleted. Until an audio has moved, it plays as
 * before (BufferLoader decodes its blob). Renders move conformed only, as they are made now.
 */
import IndexedDB, { STORES } from './IndexedDB';
import * as LocalMedia from './LocalMedia';
import * as MediaFiles from './MediaFiles';
import { SimulatedCrash, writeMedia } from './MediaImport';
import * as WaveformPeaks from './WaveformPeaks';
import { PROJECT_RATE } from '../../lib/audio/engine';
import { formatDuration } from '../../lib/utils/format';

/**
 * @typedef {Object} MigrationState
 * @property {number} done - audio moved, or tried and left as it was
 * @property {number} total - audio to move when it started
 * @property {Array<{ id: string, name: string, message: string }>} failed - left in their blobs
 * @property {boolean} diskFull - the move stopped: no space for the next one
 * @property {boolean} running
 */

/** @type {MigrationState} */
let state = { done: 0, total: 0, failed: [], diskFull: false, running: false };
/** @type {Set<(state: MigrationState) => void>} */
const listeners = new Set();
/** @type {Promise<MigrationState> | null} */
let running = null;

const publish = (/** @type {Partial<MigrationState>} */ change) => {
  state = { ...state, ...change };
  listeners.forEach(listener => listener(state));
};

/**
 * The move's state now and as it changes
 * @param {(state: MigrationState) => void} listener
 * @returns {() => void} unsubscribe
 */
export function subscribe(listener) {
  listeners.add(listener);
  listener(state);
  return () => listeners.delete(listener);
}

/** @param {Error} error */
const isDiskFull = error => error?.name === 'QuotaExceededError';

/**
 * Move one audio: its files written, then its record without the blob
 * @param {Record<string, any>} record
 * @param {(step: string) => void} [onStep]
 */
async function move(record, onStep) {
  const { workspaceUuid: uuid, id, kind, metadata, blob } = record;
  const keepOriginal = kind === 'audio';
  try {
    const files = await writeMedia({ file: blob, uuid, id, keepOriginal, onStep });
    await WaveformPeaks.save(uuid, id, files.peaks);
    onStep?.('peaks');
    const duration = files.frames / PROJECT_RATE;
    await LocalMedia.putConformed({
      uuid,
      id,
      kind,
      metadata: {
        ...metadata,
        duration: duration * 1000,
        durationFormatted: formatDuration(duration),
        channels: files.channels,
        sampleRate: files.sourceRate
      },
      media: LocalMedia.mediaFacts(files, keepOriginal)
    });
    onStep?.('record');
  } catch (error) {
    // Its blob is still in its record; a crash leaves the files to the next start
    if (!(error instanceof SimulatedCrash)) await MediaFiles.remove(uuid, id).catch(() => {});
    throw error;
  }
}

/**
 * Move every audio still kept in a blob, once at a time: a second call while it runs gets the
 * same run
 * @param {{ onStep?: (id: string, step: string) => void }} [options] - after each step (tests)
 * @returns {Promise<MigrationState>}
 */
export function migrate({ onStep } = {}) {
  running ??= (async () => {
    const records = (await IndexedDB.getInstance().getAll(STORES.LOCAL_MEDIA)).filter(
      record => record.blob && (record.kind === 'audio' || record.kind === 'derived')
    );
    publish({ done: 0, total: records.length, failed: [], diskFull: false, running: true });

    for (const record of records) {
      try {
        await move(record, onStep && (step => onStep(record.id, step)));
      } catch (error) {
        if (error instanceof SimulatedCrash) throw error;
        if (isDiskFull(error)) {
          publish({ diskFull: true });
          break;
        }
        const name = record.metadata?.name || record.metadata?.filename || record.id;
        publish({ failed: [...state.failed, { id: record.id, name, message: error?.message }] });
      }
      publish({ done: state.done + 1 });
    }
    publish({ running: false });
    return state;
  })().finally(() => {
    running = null;
  });
  return running;
}
