// @ts-check
/**
 * The signal processing of a separation in its own worker (ADR 011): normalization, chunking,
 * STFT, iSTFT, blending and resampling (separate.js), while the engine worker runs the model:
 * engine.worker.js (SCNet on the GPU) or demucs.worker.js (HT Demucs on the CPU, ADR 026).
 *
 * From the page: { type: 'connect', port } (to the engine worker), then
 * { type: 'separate', channels, sampleRate, options } -> { type: 'progress', done, total },
 * { type: 'output', start, stems } (in order), and finally { type: 'done' }, { type: 'cancelled' }
 * or { type: 'error', message }. { type: 'cancel' } stops the running separation.
 */
import { separateTrack } from './separate';

/** @typedef {import('./engine.worker').WorkerScope} WorkerScope */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

/** @type {MessagePort | null} */
let port = null;
/** @type {Map<number, { resolve: (stems: Float32Array) => void, reject: (error: Error) => void }>} */
const pending = new Map();
let nextId = 0;
/** @type {AbortController | null} */
let controller = null;

/** @type {import('./separate').RunChunk} */
const runChunk = (input, frames) =>
  new Promise((resolve, reject) => {
    if (!port) throw new Error('Not connected to the engine');
    const id = nextId++;
    pending.set(id, { resolve, reject });
    port.postMessage({ id, input, frames }, [input.buffer]);
  });

scope.onmessage = async ({ data }) => {
  if (data.type === 'connect') {
    port = data.port;
    port.onmessage = ({ data: { id, stems, error } }) => {
      const request = pending.get(id);
      pending.delete(id);
      if (error) request?.reject(new Error(error));
      else request?.resolve(stems);
    };
  } else if (data.type === 'cancel') {
    controller?.abort();
  } else if (data.type === 'separate') {
    controller = new AbortController();
    const { signal } = controller;
    try {
      await separateTrack(data.channels, data.sampleRate, runChunk, {
        ...data.options,
        signal,
        onProgress: (done, total) => scope.postMessage({ type: 'progress', done, total }),
        onOutput: ({ start, stems }) => {
          const buffers = stems.flat().map(values => values.buffer);
          scope.postMessage({ type: 'output', start, stems }, buffers);
        }
      });
      scope.postMessage({ type: 'done' });
    } catch (error) {
      if (signal.aborted) scope.postMessage({ type: 'cancelled' });
      else
        scope.postMessage({
          type: 'error',
          message: error instanceof Error ? error.message : String(error)
        });
    }
  }
};
