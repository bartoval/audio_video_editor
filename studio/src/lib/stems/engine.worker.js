// @ts-check
/**
 * The SCNet engine in its own worker (ADR 011): it owns the GPU device and runs one chunk at a
 * time for separate.worker.js, which sends spectra over a MessagePort.
 *
 * From the page: { type: 'init', manifest, weights, port } -> { type: 'ready' } or
 * { type: 'error', message }; later { type: 'lost', message } if the GPU device goes away.
 * On the port: { id, spectrum, frames } -> { id, stems } or { id, error }.
 */
import { createEngine } from './engine';
import { requestDevice } from './gpu';
import { loadWeights } from './weights';

/** @typedef {{ postMessage: (message: unknown, transfer?: Transferable[]) => void, onmessage: ((event: MessageEvent) => void) | null }} WorkerScope */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

/** @param {unknown} error */
const messageOf = error => (error instanceof Error ? error.message : String(error));

scope.onmessage = async ({ data }) => {
  if (data.type !== 'init') return;
  try {
    const device = await requestDevice();
    if (!device) throw new Error('WebGPU is not available');
    device.lost.then(info => scope.postMessage({ type: 'lost', message: info.message }));
    const engine = createEngine(device, loadWeights(device, data.manifest, data.weights));
    /** @type {MessagePort} */
    const port = data.port;
    // One chunk at a time: a request that arrives while another runs waits for it
    let queue = Promise.resolve();
    port.onmessage = ({ data: { id, spectrum, frames } }) => {
      queue = queue.then(async () => {
        try {
          const stems = await engine.runChunk(spectrum, frames);
          port.postMessage({ id, stems }, [stems.buffer]);
        } catch (error) {
          port.postMessage({ id, error: messageOf(error) });
        }
      });
    };
    scope.postMessage({ type: 'ready' });
  } catch (error) {
    scope.postMessage({ type: 'error', message: messageOf(error) });
  }
};
