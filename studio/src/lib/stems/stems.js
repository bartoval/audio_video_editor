// @ts-check
/**
 * Stem separation off the page's thread (ADR 011, ADR 026): an engine worker runs the model,
 * engine.worker.js SCNet on the GPU or demucs.worker.js HT Demucs on the CPU, while
 * separate.worker.js does the signal processing; they talk to each other directly. The page only
 * gives the track and receives the stems, a stretch at a time.
 */

/**
 * @typedef {import('./separate').Output} Output
 * @typedef {{ onOutput: (output: Output) => void | Promise<void>,
 *   onProgress?: (done: number, total: number) => void, signal?: AbortSignal,
 *   segmentSeconds?: number, overlap?: number, alignLast?: boolean }} SeparateOptions
 * @typedef {{ segmentSeconds: number, overlap: number, alignLast: boolean,
 *   input: import('./separate').ChunkInput }} Chunking
 */

/**
 * SCNet-large on the GPU (ADR 011), in 20 s chunks (section 6).
 * @param {{ manifest: import('./weights').WeightsManifest, weights: ArrayBuffer }} model
 *   the weights file (tools/stems/weights.py); its buffer is transferred to the engine worker
 */
export function createGpuStemSeparator({ manifest, weights }) {
  return startSeparator(
    new Worker(new URL('./engine.worker.js', import.meta.url), { type: 'module' }),
    { manifest, weights },
    { segmentSeconds: 20, overlap: 0.5, alignLast: true, input: 'spectrum' }
  );
}

/**
 * HT Demucs on the CPU (ADR 026), in chunks of its training length, 7.8 s, with demucs' own
 * overlap of a quarter.
 * @param {ArrayBuffer} weights the ONNX model; transferred to the engine worker
 */
export function createCpuStemSeparator(weights) {
  return startSeparator(
    new Worker(new URL('./demucs.worker.js', import.meta.url), { type: 'module' }),
    { weights },
    { segmentSeconds: 7.8, overlap: 0.25, alignLast: true, input: 'waveform' }
  );
}

/**
 * @param {Worker} engine the model's worker
 * @param {{ weights: ArrayBuffer, manifest?: import('./weights').WeightsManifest }} model its
 *   init message; the weights are transferred
 * @param {Chunking} chunking how the model's chunks are cut
 */
function startSeparator(engine, model, chunking) {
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
  engine.postMessage({ type: 'init', ...model, port: channel.port1 }, [
    channel.port1,
    model.weights
  ]);
  processing.postMessage({ type: 'connect', port: channel.port2 }, [channel.port2]);

  let busy = false;

  return {
    /** Resolves when the engine has the model ready; rejects when it cannot (no WebGPU). */
    ready,

    /**
     * Separates one track (channels are copied, the caller keeps them). Outputs are handed over
     * in order, each after the previous one's onOutput has finished. Rejects with an AbortError
     * when `signal` aborts.
     * @param {Float32Array[]} channels one or two
     * @param {number} sampleRate
     * @param {SeparateOptions} options
     */
    async separate(channels, sampleRate, { onOutput, onProgress, signal, ...overrides }) {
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
            options: { ...chunking, ...overrides }
          });
        });
      } finally {
        busy = false;
        fail = null;
        signal?.removeEventListener('abort', cancel);
      }
    },

    /** Stops both workers and frees what the engine holds (the GPU, or the CPU's memory). */
    destroy() {
      engine.terminate();
      processing.terminate();
    }
  };
}
