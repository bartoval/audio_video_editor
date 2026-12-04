// @ts-check
/**
 * Neural network operations on GPU tensors, with PyTorch's semantics and layouts.
 * Each call records its dispatches on a plan (gpu.js) and returns a new planned tensor: the plan
 * gives tensors memory when compiled, from their lifetimes.
 */
import { elementCount, grid, packParams, uploadTensor } from './gpu';
import conv2dCode from './kernels/conv2d.wgsl?raw';
import convGemmCode from './kernels/convgemm.wgsl?raw';
import convTransposeCode from './kernels/convtranspose.wgsl?raw';
import copyCode from './kernels/copy.wgsl?raw';
import elementwiseCode from './kernels/elementwise.wgsl?raw';
import gemmCode from './kernels/gemm.wgsl?raw';
import groupNormCode from './kernels/groupnorm.wgsl?raw';
import lstmCode from './kernels/lstm.wgsl?raw';

/** @typedef {import('./gpu').Tensor} Tensor */

// Values per workgroup when computing normalization statistics
const SLICE_SIZE = 32768;

/** @param {number[]} shape Row-major strides of a 4-D shape. */
const stridesOf = ([, second, third, fourth]) => [
  second * third * fourth,
  third * fourth,
  fourth,
  1
];

/**
 * @param {GPUDevice} device
 * @param {ReturnType<typeof import('./gpu').createPlan>} plan
 * @param {{ constants?: Map<string, Tensor> }} [options] constants: a cache shared between plans
 */
export function createOps(device, plan, { constants = new Map() } = {}) {
  /** A new planned tensor. @param {number[]} shape */
  const output = shape => plan.tensor(shape);

  /**
   * @param {string} entryPoint
   * @param {Tensor} input
   * @param {number[]} shape
   * @param {{ channels?: number, spatial?: number, other?: Tensor }} [options]
   */
  const elementwise = (entryPoint, input, shape, { channels = 0, spatial = 0, other } = {}) => {
    const result = output(shape);
    const total = elementCount(shape);
    plan.dispatch({
      code: elementwiseCode,
      entryPoint,
      params: packParams([total, channels, spatial]),
      tensors: other ? [input, result, other] : [input, result],
      workgroups: grid(total)
    });
    return result;
  };

  /**
   * Mean and biased variance of each item of [items, channels, ...spatial], as [items, 2]
   * (kernels/groupnorm.wgsl `slice` and `combine`), plus the uniforms the other entry points share.
   * @param {Tensor} input
   * @param {number} eps
   */
  const statistics = (input, eps) => {
    const [items, channels] = input.shape;
    const total = elementCount(input.shape);
    const spatial = total / (items * channels);
    const slices = Math.ceil((channels * spatial) / SLICE_SIZE);
    const stats = output([items, 2]);
    const partials = output([items, slices, 3]);
    const params = packParams([items, channels, spatial, total, slices, SLICE_SIZE], [eps]);
    plan.dispatch({
      code: groupNormCode,
      entryPoint: 'slice',
      params,
      tensors: [input, null, null, null, null, partials],
      workgroups: [slices, items, 1]
    });
    plan.dispatch({
      code: groupNormCode,
      entryPoint: 'combine',
      params,
      tensors: [null, stats, null, null, null, partials],
      workgroups: [items, 1, 1]
    });
    return { stats, params, total };
  };

  return {
    /** Ends a slice of the plan (see plan.boundary()). @param {string} label */
    boundary: label => plan.boundary(label),

    /** An uninitialized tensor, for results written piece by piece. @param {number[]} shape */
    empty: output,

    /** A zero-filled tensor. @param {number[]} shape */
    zeros(shape) {
      const result = output(shape);
      const total = elementCount(shape);
      plan.dispatch({
        code: elementwiseCode,
        entryPoint: 'zero',
        params: packParams([total, 0, 0]),
        tensors: [null, result],
        workgroups: grid(total)
      });
      return result;
    },

    /**
     * A tensor holding `data`, uploaded once per `key`.
     * @param {string} key
     * @param {number[]} shape
     * @param {() => Float32Array} data
     */
    constant(key, shape, data) {
      let tensor = constants.get(key);
      if (!tensor) {
        tensor = uploadTensor(device, shape, data());
        constants.set(key, tensor);
      }
      return tensor;
    },

    /**
     * Matrix product [rows, depth] x [depth, columns] (+ bias). With `transposeB`, `b` is
     * [columns, depth], as PyTorch Linear weights. `target` receives the result when given.
     * @param {Tensor} a
     * @param {Tensor} b
     * @param {{ bias?: Tensor, transposeB?: boolean, target?: Tensor }} [options]
     */
    gemm(a, b, { bias, transposeB = false, target } = {}) {
      const [rows, depth] = a.shape;
      const columns = transposeB ? b.shape[0] : b.shape[1];
      const result = target ?? output([rows, columns]);
      plan.dispatch({
        code: gemmCode,
        name: 'gemm',
        params: packParams([rows, columns, depth, transposeB ? 1 : 0, bias ? 1 : 0]),
        tensors: [a, b, bias ?? b, result],
        workgroups: [Math.ceil(columns / 64), Math.ceil(rows / 64), 1]
      });
      return result;
    },

    /**
     * Bidirectional single-layer LSTM, batch first (PyTorch nn.LSTM, batch_first=True):
     * [batch, sequence, inputs] -> [batch, sequence, 2 * hidden], forward then backward.
     * One fused dispatch per step (kernels/lstm.wgsl).
     * @param {Tensor} input
     * @param {{ weight: Tensor, bias: Tensor }} weights fused by tools/stems/weights.py:
     *   [2, inputs + hidden, 4 * hidden] and [2, 4 * hidden]
     */
    lstm(input, { weight, bias }) {
      const [batch, sequence, inputs] = input.shape;
      const hidden = weight.shape[2] / 4;
      const cell = this.zeros([2, batch, hidden]);
      const result = output([batch, sequence, 2 * hidden]);
      const workgroups = /** @type {[number, number, number]} */ ([
        (4 * hidden) / 64,
        Math.ceil(batch / 64),
        2
      ]);
      for (let step = 0; step < sequence; step++) {
        plan.dispatch({
          code: lstmCode,
          name: 'lstm',
          params: packParams([step, sequence, batch, inputs, hidden]),
          tensors: [input, weight, bias, cell, result],
          workgroups
        });
      }
      return result;
    },

    /**
     * Conv2d on [batch, channels, height, width]. `padding` is [top, left]; the output size
     * defaults to symmetric padding, `outHeight` sets it for asymmetric padding.
     * @param {Tensor} input
     * @param {Tensor} weight [outChannels, inChannels / groups, kernelHeight, kernelWidth]
     * @param {Tensor} bias
     * @param {{ stride?: number[], padding?: number[], groups?: number, outHeight?: number }} [options]
     */
    conv2d(input, weight, bias, { stride = [1, 1], padding = [0, 0], groups = 1, outHeight } = {}) {
      const [batch, inChannels, inHeight, inWidth] = input.shape;
      const [outChannels, , kernelHeight, kernelWidth] = weight.shape;
      const height =
        outHeight ?? Math.floor((inHeight + 2 * padding[0] - kernelHeight) / stride[0]) + 1;
      const width = Math.floor((inWidth + 2 * padding[1] - kernelWidth) / stride[1]) + 1;
      const result = output([batch, outChannels, height, width]);
      const total = elementCount(result.shape);
      const name = `conv2d ${kernelHeight}x${kernelWidth} ${inChannels}->${outChannels}`;
      if (groups === 1) {
        const positions = batch * height * width;
        plan.dispatch({
          code: convGemmCode,
          name,
          params: packParams([
            inChannels,
            inHeight,
            inWidth,
            outChannels,
            height,
            width,
            kernelHeight,
            kernelWidth,
            stride[0],
            stride[1],
            padding[0],
            padding[1],
            positions,
            inChannels * kernelHeight * kernelWidth
          ]),
          tensors: [input, weight, bias, result],
          workgroups: [Math.ceil(positions / 64), Math.ceil(outChannels / 64), 1]
        });
        return result;
      }
      // Depthwise: few MACs, one invocation per output
      plan.dispatch({
        code: conv2dCode,
        name: `${name} depthwise`,
        params: packParams([
          batch,
          inChannels,
          inHeight,
          inWidth,
          outChannels,
          height,
          width,
          kernelHeight,
          kernelWidth,
          stride[0],
          stride[1],
          padding[0],
          padding[1],
          groups,
          total
        ]),
        tensors: [input, weight, bias, result],
        workgroups: grid(total)
      });
      return result;
    },

    /**
     * ConvTranspose2d with a (kernel x 1) kernel and stride (stride x 1), no padding.
     * @param {Tensor} input [1, inChannels, height, width]
     * @param {Tensor} weight [inChannels, outChannels, kernel, 1]
     * @param {Tensor} bias
     * @param {number} stride
     */
    convTranspose(input, weight, bias, stride) {
      const [, inChannels, inHeight, width] = input.shape;
      const [, outChannels, kernel] = weight.shape;
      const outHeight = (inHeight - 1) * stride + kernel;
      const result = output([1, outChannels, outHeight, width]);
      const total = elementCount(result.shape);
      plan.dispatch({
        code: convTransposeCode,
        name: 'convTranspose',
        params: packParams([
          inChannels,
          inHeight,
          width,
          outChannels,
          outHeight,
          kernel,
          stride,
          total
        ]),
        tensors: [input, weight, bias, result],
        workgroups: grid(total)
      });
      return result;
    },

    /**
     * GroupNorm(1, channels) over [items, channels, ...spatial].
     * @param {Tensor} input
     * @param {Tensor} weight
     * @param {Tensor} bias
     */
    groupNorm(input, weight, bias, eps = 1e-5) {
      const { stats, params, total } = statistics(input, eps);
      const result = output(input.shape);
      plan.dispatch({
        code: groupNormCode,
        entryPoint: 'apply',
        params,
        tensors: [input, stats, weight, bias, result],
        workgroups: grid(total)
      });
      return result;
    },

    /**
     * SCNet's input normalization over the whole of each item: (x - mean) / (eps + unbiased std).
     * Also returns the stats ([items, 2]: mean, biased variance) to undo it on the output.
     * @param {Tensor} input
     */
    standardize(input, eps = 1e-5) {
      const { stats, params, total } = statistics(input, eps);
      const result = output(input.shape);
      plan.dispatch({
        code: groupNormCode,
        entryPoint: 'standardize',
        params,
        tensors: [input, stats, null, null, result],
        workgroups: grid(total)
      });
      return { result, stats };
    },

    /**
     * Undoes standardize() on an output: x * unbiased std + mean, `stats` and `inputShape` from
     * the standardized input.
     * @param {Tensor} input
     * @param {Tensor} stats
     * @param {number[]} inputShape
     */
    restore(input, stats, inputShape) {
      const [items, channels] = inputShape;
      const spatial = elementCount(inputShape) / (items * channels);
      const total = elementCount(input.shape);
      const result = output(input.shape);
      plan.dispatch({
        code: groupNormCode,
        entryPoint: 'restore',
        params: packParams([items, channels, spatial, total, 0, 0], [0]),
        tensors: [input, stats, null, null, result],
        workgroups: grid(total)
      });
      return result;
    },

    /**
     * GLU over dim 1 of [items, 2 * channels, ...spatial].
     * @param {Tensor} input
     */
    glu(input) {
      const [items, doubled, ...rest] = input.shape;
      const channels = doubled / 2;
      const spatial = elementCount(rest);
      return elementwise('glu', input, [items, channels, ...rest], { channels, spatial });
    },

    /** @param {Tensor} input */
    gelu: input => elementwise('gelu', input, input.shape),

    /** @param {Tensor} input */
    swish: input => elementwise('swish', input, input.shape),

    /** @param {Tensor} input @param {Tensor} other */
    add: (input, other) => elementwise('add', input, input.shape, { other }),

    /**
     * Copies a 4-D region of `input` into `target` (allocated when not given).
     * `permutation` reorders the input's axes, as tensor.permute(); `start` and `size`
     * select the region in the permuted view; `at` is where it lands in the target.
     * @param {Tensor} input
     * @param {{ permutation?: number[], start?: number[], size?: number[], target?: Tensor,
     *   at?: number[] }} [options]
     */
    copy(
      input,
      { permutation = [0, 1, 2, 3], start = [0, 0, 0, 0], size, target, at = [0, 0, 0, 0] } = {}
    ) {
      const inStrides = stridesOf(input.shape);
      const viewStrides = permutation.map(axis => inStrides[axis]);
      const viewShape = permutation.map(axis => input.shape[axis]);
      const shape = size ?? viewShape.map((dim, axis) => dim - start[axis]);
      const result = target ?? output(shape);
      const outStrides = stridesOf(result.shape);
      const offsetIn = start.reduce((sum, value, axis) => sum + value * viewStrides[axis], 0);
      const offsetOut = at.reduce((sum, value, axis) => sum + value * outStrides[axis], 0);
      const total = elementCount(shape);
      plan.dispatch({
        code: copyCode,
        name: 'copy',
        params: packParams([...shape, ...viewStrides, ...outStrides, offsetIn, offsetOut, total]),
        tensors: [input, result],
        workgroups: grid(total)
      });
      return result;
    }
  };
}
