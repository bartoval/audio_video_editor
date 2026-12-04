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
import { chooseMethod, closeConformed, openConformed, readFrames } from './files.js';

/**
 * @typedef {{ onmessage: ((event: MessageEvent) => void) | null,
 *   postMessage: (message: unknown) => void }} WorkerScope
 */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

/** How long it waits for a request before it looks at the rings again, ms */
const WAKE = 10;

/**
 * @typedef {Object} Source
 * @property {Promise<import('./files.js').OpenFile | null>} opening - null when it failed
 */

/** @type {Map<number, Source>} */
const sources = new Map();
/** @type {import('./files.js').ReadMethod} */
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

/** @param {{ index: number, uuid: string, id: string, channels: number }} message */
function open({ index, uuid, id, channels }) {
  close(index);
  const opening = openConformed({ uuid, id, channels }, method).catch(error => {
    scope.postMessage({ type: 'failed', index, message: error?.message ?? String(error) });
    return null;
  });
  sources.set(index, { opening });
}

/** @param {number} index */
function close(index) {
  const source = sources.get(index);
  sources.delete(index);
  source?.opening.then(file => file && closeConformed(file));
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
      const file = await source.opening;
      if (!file) {
        filler.fail(job);
        continue;
      }
      try {
        filler.complete(job, await readFrames(file, job.frame, job.count));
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
    method = data.method ?? (await chooseMethod());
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
