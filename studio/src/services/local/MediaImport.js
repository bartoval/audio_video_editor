// @ts-check

/**
 * An audio's files written on this device (ADR 016, section 2): the original as imported (when it
 * is kept) and the conformed copy, by conform.worker.js, one file at a time. When the worker must
 * leave a file to the browser, the page decodes it (decodeAudioData exists only here) and hands
 * the samples back. The record is the caller's to write, after.
 */
import { decode, PROJECT_RATE } from '../../lib/audio/engine';

/**
 * @typedef {import('../../lib/audio/conform/conform').Conformed & {
 *   originalBytes: number | null, sha256: string | null, conformedBytes: number,
 *   peaks: import('../../lib/audio/peaks').Peaks }} ConformedFiles
 */

/** A file the browser could not decode either */
export class CannotDecodeError extends Error {}

/** The writing stopped where a test asked, as a closed tab stops it: nothing cleaned up */
export class SimulatedCrash extends Error {}

/** @type {Worker | null} */
let worker = null;
let nextJob = 0;
/** @type {Promise<unknown>} */
let queue = Promise.resolve();

/**
 * @param {Object} options
 * @param {Blob} options.file
 * @param {string} options.uuid
 * @param {string} options.id
 * @param {boolean} options.keepOriginal
 * @param {(step: string) => void} [options.onStep] - after each step (tests); what it throws
 *   stops the worker there, and a SimulatedCrash is then left uncleaned, as a closed tab
 * @returns {Promise<ConformedFiles>}
 */
export function writeMedia(options) {
  const run = queue.then(() => job(options));
  queue = run.catch(() => {});
  return run;
}

/** @param {Parameters<typeof writeMedia>[0]} options */
function job({ file, uuid, id, keepOriginal, onStep }) {
  worker ??= new Worker(new URL('./conform.worker.js', import.meta.url), { type: 'module' });
  const current = worker;
  const job = nextJob++;
  let undecodable = false;

  return new Promise((resolve, reject) => {
    const stop = () => {
      current.removeEventListener('message', listen);
      current.removeEventListener('error', fail);
    };
    const fail = (/** @type {ErrorEvent} */ event) => {
      stop();
      reject(new Error(event.message || 'The import stopped'));
    };
    const listen = async (/** @type {MessageEvent} */ { data }) => {
      if (data.job !== job) return;
      if (data.type === 'fallback') {
        try {
          const buffer = await decode(file, { sampleRate: data.sampleRate ?? PROJECT_RATE });
          const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
            buffer.getChannelData(c).slice()
          );
          const transfer = channels.map(channel => channel.buffer);
          current.postMessage(
            { type: 'decoded', job, sampleRate: buffer.sampleRate, channels },
            transfer
          );
        } catch (error) {
          undecodable = true;
          current.postMessage({ type: 'decoded', job, error: String(error?.message ?? error) });
        }
        return;
      }
      if (data.type === 'step') {
        try {
          onStep?.(data.step);
          current.postMessage({ type: 'continue', job });
        } catch (error) {
          // A test's stop, or a failure it makes there: the worker goes, mid-step
          stop();
          current.terminate();
          worker = null;
          reject(error);
        }
        return;
      }
      stop();
      if (data.type === 'done') {
        const { type: _type, job: _job, ...files } = data;
        resolve(files);
      } else if (undecodable) {
        reject(new CannotDecodeError(data.message));
      } else {
        const error = new Error(data.message);
        error.name = data.name;
        reject(error);
      }
    };
    current.addEventListener('message', listen);
    current.addEventListener('error', fail);
    current.postMessage({
      type: 'conform',
      job,
      file,
      uuid,
      id,
      keepOriginal,
      rate: PROJECT_RATE,
      steps: Boolean(onStep)
    });
  });
}
