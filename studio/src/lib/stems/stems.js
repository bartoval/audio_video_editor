// @ts-check
/**
 * Stem separation off the page's thread (ADR 011): engine.worker.js runs the model on the GPU,
 * separate.worker.js the signal processing, and they talk to each other directly. The page only
 * gives the track and receives the stems, a stretch at a time.
 */

/**
 * @typedef {import('./separate').Output} Output
 * @typedef {{ onOutput: (output: Output) => void | Promise<void>,
 *   onProgress?: (done: number, total: number) => void, signal?: AbortSignal,
 *   segmentSeconds?: number, overlap?: number, alignLast?: boolean }} SeparateOptions
 */

/** The chunking the app uses (ADR 011, section 6). */
export const CHUNKING = Object.freeze({ segmentSeconds: 20, overlap: 0.5, alignLast: true });

/**
 * @param {{ manifest: import('./weights').WeightsManifest, weights: ArrayBuffer }} model
 *   the weights file (tools/stems/weights.py); its buffer is transferred to the engine worker
 */
export function createStemSeparator({ manifest, weights }) {
  const engine = new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' });
  const processing = new Worker(new URL('./separate.worker.js', import.meta.url), {
    type: 'module'
  });
  const channel = new MessageChannel();
  /** @type {((error: Error) => void) | null} rejects the running separation */
  let fail = null;

  const ready = new Promise((resolve, reject) => {
    engine.onmessage = ({ data }) => {
      if (data.type === 'ready') resolve(undefined);
      const error = data.type === 'error' || data.type === 'lost' ? new Error(data.message) : null;
      if (error) {
        reject(error);
        fail?.(error);
      }
    };
  });
  engine.postMessage({ type: 'init', manifest, weights, port: channel.port1 }, [
    channel.port1,
    weights
  ]);
  processing.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2]);

  let busy = false;

  return {
    /** Resolves when the GPU and the weights are ready; rejects without WebGPU. */
    ready,

    /**
     * Separates one track (channels are copied, the caller keeps them). Outputs are handed over
     * in order, each after the previous one's onOutput has finished. Rejects with an AbortError
     * when `signal` aborts.
     * @param {Float32Array[]} channels one or two
     * @param {number} sampleRate
     * @param {SeparateOptions} options
     */
    async separate(channels, sampleRate, { onOutput, onProgress, signal, ...chunking }) {
      await ready;
      if (busy) throw new Error('A separation is already running');
      signal?.throwIfAborted();
      busy = true;
      const cancel = () => processing.postMessage({ type: 'cancel' });
      signal?.addEventListener('abort', cancel);
      try {
        await new Promise((resolve, reject) => {
          let writes = Promise.resolve();
          fail = reject;
          processing.onmessage = ({ data }) => {
            if (data.type === 'progress') onProgress?.(data.done, data.total);
            else if (data.type === 'output') {
              writes = writes.then(() => onOutput({ start: data.start, stems: data.stems }));
              writes.catch(reject);
            } else if (data.type === 'done') writes.then(resolve, reject);
            else if (data.type === 'cancelled')
              reject(signal?.reason ?? new DOMException('Cancelled', 'AbortError'));
            else if (data.type === 'error') reject(new Error(data.message));
          };
          processing.postMessage({
            type: 'separate',
            channels,
            sampleRate,
            options: { ...CHUNKING, ...chunking }
          });
        });
      } finally {
        busy = false;
        fail = null;
        signal?.removeEventListener('abort', cancel);
      }
    },

    /** Stops both workers and frees the GPU. */
    destroy() {
      engine.terminate();
      processing.terminate();
    }
  };
}
