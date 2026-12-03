// @ts-check
/**
 * SCNet on a WebGPU device (ADR 011): the network is planned and compiled for one chunk length,
 * then run chunk after chunk. A chunk of another length replaces the plan.
 */
import { createPlan, readTensor } from './gpu';
import { createOps } from './ops';
import { forward } from './scnet';
import { BINS } from './spectrogram';

/**
 * @typedef {import('./gpu').Tensor} Tensor
 * @typedef {{ frames: number, plan: ReturnType<typeof createPlan>, input: Tensor, output: Tensor }} Compiled
 * @typedef {{ profile?: boolean, onSlice?: (label: string, done: number, total: number) => void,
 *   signal?: AbortSignal }} RunOptions
 */

/**
 * @param {GPUDevice} device
 * @param {import('./weights').Weights} weight
 */
export function createEngine(device, weight) {
  /** @type {Compiled | null} */
  let current = null;
  /** @type {Map<string, Tensor>} shared by the plans: DFT matrices */
  const constants = new Map();

  /** The compiled network for chunks of `frames` STFT frames. @param {number} frames */
  async function prepare(frames) {
    if (current?.frames === frames) return current;
    current?.plan.destroy();
    current = null;
    const plan = createPlan(device);
    const ops = createOps(device, plan, { constants });
    const input = plan.tensor([1, 4, BINS, frames]);
    plan.input(input);
    const output = forward(ops, weight, input);
    plan.pin(output);
    await plan.compile();
    current = { frames, plan, input, output };
    return current;
  }

  return {
    prepare,

    /**
     * The network on one chunk's spectrum (separate.js RunChunk).
     * @param {Float32Array} spectrum [1, 4, BINS, frames]
     * @param {number} frames
     * @param {RunOptions} [options]
     */
    async runChunk(spectrum, frames, options) {
      const { plan, input, output } = await prepare(frames);
      await plan.run([[input, spectrum]], options);
      return readTensor(device, output);
    },

    /** GPU memory of the compiled plan, weights excluded. */
    get memoryBytes() {
      return current?.plan.memoryBytes ?? 0;
    },

    /** GPU time per kernel over the profiled runs since the last call. */
    timings: () => current?.plan.timings() ?? [],

    destroy() {
      current?.plan.destroy();
      current = null;
      for (const { buffer } of constants.values()) buffer?.destroy();
      constants.clear();
    }
  };
}
