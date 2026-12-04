// @ts-check
/**
 * The mixer's reader (ADR 016, section 3), in its own worker: it fills the rings the mixer asks
 * for (rings.js) from the conformed copies in OPFS, float32 frames at their place in the file.
 * It knows sources by index only; the page says which file each index is.
 *
 * Reads take no exclusive lock, and do not wait for the page's thread (measured in stage 3):
 * - 'sync': read-only sync access handles, where many can be open on a file (Chromium);
 * - 'reader': else getFile() and a slice read with FileReaderSync (Firefox, where a slice's
 *   arrayBuffer() is served only when the page's thread is free);
 * - 'slice': getFile() and a slice's arrayBuffer(), where there is neither.
 * It wakes when the mixer asks for a ring (the mixer notifies the pool's wake word) and at least
 * every WAKE ms, to refill the rings that slide.
 *
 * From the page: { type: 'start', memory, rings, lowWater, chunk, method? }, answered by
 * { type: 'started', method }; { type: 'source', index, uuid, id, channels };
 * { type: 'forget', index }; and, for tests, { type: 'stall', ms }: nothing is read for that long.
 * To the page: { type: 'failed', index, message } when a source cannot be read.
 */
import { createRingFiller, wakeView } from './rings.js';

/**
 * @typedef {{ onmessage: ((event: MessageEvent) => void) | null,
 *   postMessage: (message: unknown) => void }} WorkerScope
 */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

/** FileReaderSync, a worker's own (not in the page's types) */
const SyncReader = /** @type {any} */ (globalThis).FileReaderSync;
/** How long it waits for a request before it looks at the rings again, ms */
const WAKE = 10;
const FOLDER = 'audio';
const CONFORMED = 'conformed';

/**
 * @typedef {Object} Source
 * @property {number} channels
 * @property {Promise<void>} opening
 * @property {any} [handle] - a read-only sync access handle
 * @property {File} [file] - else the file, read by slices
 * @property {boolean} [failed]
 */

/** @type {Map<number, Source>} */
const sources = new Map();
/** @type {'sync' | 'slice' | 'reader'} */
let method = 'slice';
/** @type {ReturnType<typeof createRingFiller> | null} */
let filler = null;
/** @type {Int32Array | null} */
let wake = null;
let run = 0;
let stalledUntil = 0;

/** A turn of the event loop, so that messages get in between two passes */
const channel = new MessageChannel();
const turn = () =>
  new Promise(resolve => {
    channel.port1.onmessage = resolve;
    channel.port2.postMessage(0);
  });
const sleep = (/** @type {number} */ ms) => new Promise(resolve => setTimeout(resolve, ms));

/** Whether two read-only sync access handles open on one file here: then reads share it */
async function sharedHandles() {
  const root = await navigator.storage.getDirectory();
  const name = `reader-probe-${crypto.randomUUID()}`;
  const handles = [];
  try {
    const file = /** @type {any} */ (await root.getFileHandle(name, { create: true }));
    handles.push(await file.createSyncAccessHandle({ mode: 'read-only' }));
    handles.push(await file.createSyncAccessHandle({ mode: 'read-only' }));
    return true;
  } catch {
    return false;
  } finally {
    handles.forEach(handle => handle.close());
    await root.removeEntry(name).catch(() => {});
  }
}

/** @param {{ index: number, uuid: string, id: string, channels: number }} message */
function open({ index, uuid, id, channels }) {
  close(index);
  /** @type {Source} */
  const source = { channels, opening: Promise.resolve() };
  source.opening = (async () => {
    const root = await navigator.storage.getDirectory();
    const folder = await (
      await (await root.getDirectoryHandle(FOLDER)).getDirectoryHandle(uuid)
    ).getDirectoryHandle(id);
    const file = /** @type {any} */ (await folder.getFileHandle(CONFORMED));
    if (method === 'sync') source.handle = await file.createSyncAccessHandle({ mode: 'read-only' });
    else source.file = await file.getFile();
  })().catch(error => {
    source.failed = true;
    scope.postMessage({ type: 'failed', index, message: error?.message ?? String(error) });
  });
  sources.set(index, source);
}

/** @param {number} index */
function close(index) {
  const source = sources.get(index);
  sources.delete(index);
  source?.opening.then(() => source.handle?.close());
}

/**
 * Frames of a source, interleaved: fewer than asked past the file's end
 * @param {Source} source
 * @param {number} frame
 * @param {number} count
 * @returns {Float32Array | Promise<Float32Array>}
 */
function read(source, frame, count) {
  const at = frame * source.channels * 4;
  const bytes = count * source.channels * 4;
  if (source.handle) {
    const samples = new Float32Array(count * source.channels);
    const got = source.handle.read(samples, { at });
    return got === bytes ? samples : samples.subarray(0, Math.floor(got / 4));
  }
  const slice = /** @type {File} */ (source.file).slice(at, at + bytes);
  if (method === 'reader') {
    const buffer = new SyncReader().readAsArrayBuffer(slice);
    return new Float32Array(buffer, 0, Math.floor(buffer.byteLength / 4));
  }
  return slice
    .arrayBuffer()
    .then(buffer => new Float32Array(buffer, 0, Math.floor(buffer.byteLength / 4)));
}

/** @param {number} mine - this run: another start ends it */
async function loop(mine) {
  const waitAsync = /** @type {any} */ (Atomics).waitAsync;
  while (mine === run && filler && wake) {
    if (performance.now() < stalledUntil) {
      await sleep(Math.min(WAKE, stalledUntil - performance.now()));
      continue;
    }
    const seen = Atomics.load(wake, 0);
    const jobs = filler.jobs();
    for (const job of jobs) {
      const source = sources.get(job.source);
      if (!source) {
        // The page's message naming this source is on its way
        filler.retry(job);
        continue;
      }
      await source.opening;
      if (source.failed) {
        filler.fail(job);
        continue;
      }
      try {
        filler.complete(job, await read(source, job.frame, job.count));
      } catch (error) {
        filler.fail(job);
        scope.postMessage({ type: 'failed', index: job.source, message: String(error) });
      }
    }
    // With work done there may be more: a turn for the page's messages, then again. Without,
    // until the mixer asks for a ring, or the rings that slide need more.
    if (jobs.length) await turn();
    else if (waitAsync) await waitAsync(wake, 0, seen, WAKE).value;
    else await sleep(WAKE / 2);
  }
}

scope.onmessage = async ({ data }) => {
  if (data.type === 'start') {
    const mine = ++run;
    if (data.method) method = data.method;
    else if (await sharedHandles()) method = 'sync';
    else method = SyncReader ? 'reader' : 'slice';
    if (mine !== run) return;
    filler = createRingFiller(data.memory, data.rings, {
      lowWater: data.lowWater,
      chunk: data.chunk
    });
    wake = wakeView(data.memory, data.rings);
    scope.postMessage({ type: 'started', method });
    loop(mine);
  } else if (data.type === 'source') {
    open(data);
  } else if (data.type === 'forget') {
    close(data.index);
  } else if (data.type === 'stall') {
    stalledUntil = performance.now() + data.ms;
  }
};
