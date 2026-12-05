// @ts-check
/**
 * The engine's side of a separation's chunks, which separate.worker.js sends over a MessagePort:
 * { id, input, frames } -> { id, stems } or { id, error }. Both engine workers answer the same way
 * (engine.worker.js on the GPU, demucs.worker.js on the CPU).
 */

/** @param {unknown} error */
export const messageOf = error => (error instanceof Error ? error.message : String(error));

/**
 * Run each chunk that arrives on `port`, one at a time: a chunk that arrives while another runs
 * waits for it
 * @param {MessagePort} port
 * @param {(input: Float32Array, frames: number) => Promise<Float32Array>} run - the model on one
 *   chunk, its stems as the separation reads them (separate.js RunChunk)
 */
export function answerChunks(port, run) {
  let queue = Promise.resolve();
  port.onmessage = ({ data: { id, input, frames } }) => {
    queue = queue.then(async () => {
      try {
        const stems = await run(input, frames);
        port.postMessage({ id, stems }, [stems.buffer]);
      } catch (error) {
        port.postMessage({ id, error: messageOf(error) });
      }
    });
  };
}
