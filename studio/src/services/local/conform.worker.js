// @ts-check
/**
 * The import's writing (ADR 016, section 2), in its own worker: an audio's folder in OPFS, the
 * original as imported (written, then read back and checked: length and SHA-256), the conformed
 * copy written as it is made (conform: decoded, resampled), its waveform peaks in the same pass.
 * It holds the write lock (MediaFiles.WRITE_LOCK) the whole time, so the clean-up at start never
 * takes its files for orphans. Its record is the page's to write, after.
 *
 * From the page: { type: 'conform', job, file, uuid, id, keepOriginal, rate, steps }
 *   -> { type: 'fallback', job, sampleRate } when the browser must decode it, answered by
 *      { type: 'decoded', job, sampleRate, channels } (or { type: 'decoded', job, error });
 *   -> with `steps`, { type: 'step', job, step } after each step, answered by { type: 'continue' };
 *   -> { type: 'done', job, ...ConformedFiles } or { type: 'failed', job, message, name }.
 */
import { conform } from '../../lib/audio/conform/conform';
import { createPeaksBuilder } from '../../lib/audio/peaks';
import { loadResampler } from '../../lib/audio/resampler/resampler';
import resamplerUrl from '../../lib/audio/resampler/resampler.wasm?url';
import { createSha256 } from '../../lib/utils/sha256';
import { CONFORMED, ORIGINAL, WRITE_LOCK, folder } from './MediaFiles';

/**
 * @typedef {{ onmessage: ((event: MessageEvent) => void) | null,
 *   postMessage: (message: unknown, transfer?: Transferable[]) => void }} WorkerScope
 */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

/** Bytes read or written at a time */
const CHUNK = 1 << 20;

/** @type {ReturnType<typeof loadResampler> | null} */
let resampler = null;
/** @type {Map<number, (data: any) => void>} answers the page sends to a job */
const waiting = new Map();

/** The page's answer to a job's question */
const ask = (/** @type {number} */ job, /** @type {Record<string, unknown>} */ message) =>
  new Promise(resolve => {
    waiting.set(job, resolve);
    scope.postMessage({ ...message, job });
  });

/**
 * A file written whole through a sync access handle, from a stream, with its SHA-256
 * @param {any} handle - FileSystemSyncAccessHandle
 * @param {Blob} source
 */
async function writeStream(handle, source) {
  handle.truncate(0);
  const hash = createSha256();
  const reader = source.stream().getReader();
  let at = 0;
  for (let read = await reader.read(); !read.done; read = await reader.read()) {
    hash.update(read.value);
    handle.write(read.value, { at });
    at += read.value.length;
  }
  handle.flush();
  return { bytes: at, sha256: hash.digest() };
}

/** The SHA-256 of what a sync access handle holds, read back a piece at a time */
function readBackHash(/** @type {any} */ handle, /** @type {number} */ bytes) {
  const hash = createSha256();
  const buffer = new Uint8Array(CHUNK);
  for (let at = 0; at < bytes; at += CHUNK) {
    const read = handle.read(buffer.subarray(0, Math.min(CHUNK, bytes - at)), { at });
    hash.update(buffer.subarray(0, read));
  }
  return hash.digest();
}

/** @param {any} data */
async function run({ job, file, uuid, id, keepOriginal, rate, steps }) {
  const step = async (/** @type {string} */ name) => {
    if (steps) await ask(job, { type: 'step', step: name });
  };
  resampler ??= fetch(resamplerUrl)
    .then(response => response.arrayBuffer())
    .then(loadResampler);
  const module = await resampler;
  const dir = await folder(uuid, id, true);
  await step('folder');

  let original = null;
  if (keepOriginal) {
    const handle = await /** @type {any} */ (
        await dir.getFileHandle(ORIGINAL, { create: true })
    ).createSyncAccessHandle();
    try {
      original = await writeStream(handle, file);
      await step('original');
      if (
        handle.getSize() !== file.size ||
        readBackHash(handle, original.bytes) !== original.sha256
      ) {
        throw new Error('The copy of the file on this device does not match it');
      }
    } finally {
      handle.close();
    }
    await step('verified');
  }

  const handle = await /** @type {any} */ (
      await dir.getFileHandle(CONFORMED, { create: true })
  ).createSyncAccessHandle();
  let at = 0;
  /** @type {ReturnType<typeof createPeaksBuilder> | null} */
  let peaks = null;
  try {
    handle.truncate(0);
    let halfway = false;
    const conformed = await conform({
      file,
      resampler: module,
      rate,
      decodeFallback: async sampleRate => {
        const answer = await ask(job, { type: 'fallback', sampleRate });
        if (answer.error) throw new Error(answer.error);
        return { sampleRate: answer.sampleRate, channels: answer.channels };
      },
      write: async (interleaved, channels) => {
        peaks ??= createPeaksBuilder(channels, rate);
        peaks.add(interleaved);
        handle.write(
          new Uint8Array(interleaved.buffer, interleaved.byteOffset, interleaved.byteLength),
          { at }
        );
        at += interleaved.byteLength;
        if (!halfway) {
          halfway = true;
          await step('conforming');
        }
      },
      discard: () => {
        handle.truncate(0);
        at = 0;
        peaks = null;
      }
    });
    handle.flush();
    await step('conformed');
    return {
      ...conformed,
      originalBytes: original?.bytes ?? null,
      sha256: original?.sha256 ?? null,
      conformedBytes: at,
      peaks: (peaks ?? createPeaksBuilder(conformed.channels, rate)).finish()
    };
  } finally {
    handle.close();
  }
}

scope.onmessage = ({ data }) => {
  if (data.type !== 'conform') {
    waiting.get(data.job)?.(data);
    waiting.delete(data.job);
    return;
  }
  navigator.locks
    .request(WRITE_LOCK, { mode: 'shared' }, () => run(data))
    .then(result => scope.postMessage({ type: 'done', job: data.job, ...result }))
    .catch(error =>
      scope.postMessage({
        type: 'failed',
        job: data.job,
        message: error?.message ?? String(error),
        name: error?.name ?? 'Error'
      })
    );
};
