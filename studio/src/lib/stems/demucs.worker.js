// @ts-check
/**
 * HT Demucs on the CPU in its own worker (ADR 026): onnxruntime-web runs the model on
 * WebAssembly threads, one chunk at a time for separate.worker.js, which sends waveforms over a
 * MessagePort. It answers the same messages as engine.worker.js.
 *
 * From the page: { type: 'init', weights, port } -> { type: 'ready' } or
 * { type: 'error', message }. On the port: { id, input, frames } (a waveform) -> { id, stems } or
 * { id, error }.
 */
import { InferenceSession, Tensor, env } from 'onnxruntime-web/wasm';
import { answerChunks, messageOf } from './chunkPort';
// onnxruntime's own module, loaded from its file: its threads start from that file. From this
// worker's bundle, which also holds a copy, each thread would run this worker again
import runtimeUrl from 'onnxruntime-web/ort-wasm-simd-threaded.mjs?url';
import wasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';

/** @typedef {import('./engine.worker').WorkerScope} WorkerScope */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

/** Threads: every core but one, which stays for the page and its audio; more than 8 were no
 * faster on a 16-core CPU and took more memory (ADR 026). */
const THREADS_MAX = 8;

scope.onmessage = async ({ data }) => {
  if (data.type !== 'init') return;
  try {
    env.wasm.wasmPaths = { mjs: runtimeUrl, wasm: wasmUrl };
    env.wasm.numThreads = Math.max(
      1,
      Math.min(THREADS_MAX, (navigator.hardwareConcurrency || 2) - 1)
    );
    const session = await InferenceSession.create(new Uint8Array(data.weights), {
      executionProviders: ['wasm'],
      graphOptimizationLevel: 'all'
    });
    const [inputName] = session.inputNames;
    const [outputName] = session.outputNames;
    answerChunks(data.port, async (input, frames) => {
      const result = await session.run({
        [inputName]: new Tensor('float32', input, [1, 2, frames])
      });
      return /** @type {Float32Array} */ (result[outputName].data);
    });
    scope.postMessage({ type: 'ready' });
  } catch (error) {
    scope.postMessage({ type: 'error', message: messageOf(error) });
  }
};
