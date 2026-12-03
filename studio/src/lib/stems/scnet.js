// @ts-check
/**
 * SCNet-large forward pass on the GPU, block by block as in third_party/SCNet/scnet/SCNet.py
 * (steammeros). Tensors keep PyTorch's layouts so each block can be checked against the
 * reference (tools/stems/reference.py).
 */

/**
 * @typedef {import('./gpu').Tensor} Tensor
 * @typedef {import('./weights').Weights} Weights
 * @typedef {ReturnType<typeof import('./ops').createOps>} Ops
 */

// Frequency bands of the SD and SU layers: share of the bins, down-sampling stride, kernel.
// SCNet-large's config (band_SR), not the code's defaults.
const BANDS = [
  { share: 0.225, stride: 1, kernel: 3 },
  { share: 0.372, stride: 4, kernel: 4 },
  { share: 0.403, stride: 16, kernel: 16 }
];

/** @param {Tensor} tensor @param {number[]} shape */
const reshape = (tensor, shape) => ({ ...tensor, shape });

/**
 * Band limits along the frequency axis, as SDlayer.forward splits them.
 * @param {number} frequencies
 * @returns {[number, number][]}
 */
export function bandSplits(frequencies) {
  const low = Math.ceil(frequencies * BANDS[0].share);
  const mid = Math.ceil(frequencies * (BANDS[0].share + BANDS[1].share));
  return [
    [0, low],
    [low, mid],
    [mid, frequencies]
  ];
}

/**
 * ConvolutionModule on [rows, channels, 1, frames]: residual layers of GroupNorm, Conv1d, GLU,
 * depthwise Conv1d, GroupNorm, Swish, Conv1d.
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {string} prefix
 * @param {Tensor} input
 * @param {number} depth
 * @param {(name: string, tensor: Tensor) => void} [inspect]
 */
function convolutionModule(ops, weight, prefix, input, depth, inspect) {
  /** @param {string} name Conv1d weights [out, in, k] as Conv2d [out, in, 1, k] */
  const conv1d = name => {
    const tensor = weight(`${name}.weight`);
    const [outChannels, inChannels, kernel] = tensor.shape;
    return reshape(tensor, [outChannels, inChannels, 1, kernel]);
  };
  let x = input;
  for (let layer = 0; layer < depth; layer++) {
    const name = `${prefix}.layers.${layer}`;
    const residual = x;
    let branch = ops.groupNorm(residual, weight(`${name}.0.weight`), weight(`${name}.0.bias`));
    branch = ops.conv2d(branch, conv1d(`${name}.1`), weight(`${name}.1.bias`), {
      padding: [0, 1]
    });
    branch = ops.glu(branch);
    const hidden = branch.shape[1];
    branch = ops.conv2d(branch, conv1d(`${name}.3`), weight(`${name}.3.bias`), {
      padding: [0, 1],
      groups: hidden
    });
    branch = ops.groupNorm(branch, weight(`${name}.4.weight`), weight(`${name}.4.bias`));
    branch = ops.swish(branch);
    branch = ops.conv2d(branch, conv1d(`${name}.6`), weight(`${name}.6.bias`));
    inspect?.(name, branch);
    x = ops.add(residual, branch);
  }
  return x;
}

/**
 * SDblock: each band down-sampled by its own convolution, refined by a ConvolutionModule
 * per row, then the bands joined again (the skip) and mixed by a 3x3 convolution.
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {string} prefix e.g. 'encoder.0'
 * @param {Tensor} input [1, channels, frequencies, frames]
 * @param {(name: string, tensor: Tensor) => void} [inspect] receives every intermediate block
 */
export function sdBlock(ops, weight, prefix, input, inspect) {
  const [, inChannels, frequencies, frames] = input.shape;
  const depths = [3, 2, 1];
  const bands = bandSplits(frequencies).map(([start, end], index) => {
    const { stride, kernel } = BANDS[index];
    const length = end - start;
    const padding = stride === 1 ? kernel - stride : (stride - (length % stride)) % stride;
    const extracted = ops.copy(input, {
      start: [0, 0, start, 0],
      size: [1, inChannels, length, frames]
    });
    const name = `${prefix}.SDlayer.convs.${index}`;
    const band = ops.conv2d(extracted, weight(`${name}.weight`), weight(`${name}.bias`), {
      stride: [stride, 1],
      padding: [Math.floor(padding / 2), 0],
      outHeight: Math.floor((length + padding - kernel) / stride) + 1
    });
    inspect?.(name, band);
    return band;
  });

  const [, channels] = bands[0].shape;
  const joined = bands.reduce((sum, band) => sum + band.shape[2], 0);
  const skip = ops.empty([1, channels, joined, frames]);
  let row = 0;
  bands.forEach((band, index) => {
    const count = band.shape[2];
    // [1, channels, rows, frames] -> [rows, channels, 1, frames]: the Conv1d stack runs per row
    const perRow = ops.copy(band, { permutation: [2, 1, 0, 3] });
    const name = `${prefix}.conv_modules.${index}`;
    const refined = convolutionModule(ops, weight, name, perRow, depths[index], inspect);
    inspect?.(name, refined);
    // GELU, then back to [1, channels, rows, frames] at the band's rows of the skip
    ops.copy(ops.gelu(refined), { permutation: [2, 1, 0, 3], target: skip, at: [0, 0, row, 0] });
    row += count;
  });
  inspect?.(`${prefix}.skip`, skip);

  const output = ops.conv2d(
    skip,
    weight(`${prefix}.globalconv.weight`),
    weight(`${prefix}.globalconv.bias`),
    {
      padding: [1, 1]
    }
  );
  inspect?.(`${prefix}.globalconv`, output);
  return {
    output,
    skip,
    lengths: bands.map(band => band.shape[2]),
    originalLengths: bandSplits(frequencies).map(([start, end]) => end - start)
  };
}

/**
 * DualPathRNN: a bidirectional LSTM across frequencies (one sequence per frame), then one across
 * frames (one sequence per frequency), each after a GroupNorm, followed by a Linear and a residual.
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {string} prefix e.g. 'separation_net.dp_modules.0'
 * @param {Tensor} input [1, channels, frequencies, frames]
 * @param {(name: string, tensor: Tensor) => void} [inspect]
 */
export function dualPath(ops, weight, prefix, input, inspect) {
  const [, channels, frequencies, frames] = input.shape;
  // [1, channels, frequencies, frames] permuted so that [batch, sequence] lead, then back
  const paths = [
    { batch: frames, sequence: frequencies, toSequences: [0, 3, 2, 1], back: [0, 3, 2, 1] },
    { batch: frequencies, sequence: frames, toSequences: [0, 2, 3, 1], back: [0, 3, 1, 2] }
  ];
  let x = input;
  paths.forEach(({ batch, sequence, toSequences, back }, index) => {
    const residual = x;
    const normalized = ops.groupNorm(
      residual,
      weight(`${prefix}.norm_layers.${index}.weight`),
      weight(`${prefix}.norm_layers.${index}.bias`)
    );
    inspect?.(`${prefix}.norm_layers.${index}`, normalized);
    const sequences = ops.copy(normalized, { permutation: toSequences });
    const recurrent = ops.lstm(reshape(sequences, [batch, sequence, channels]), {
      weight: weight(`${prefix}.lstm_layers.${index}.fused_weight`),
      bias: weight(`${prefix}.lstm_layers.${index}.fused_bias`)
    });
    inspect?.(`${prefix}.lstm_layers.${index}`, recurrent);
    const linear = `${prefix}.linear_layers.${index}`;
    const projected = ops.gemm(
      reshape(recurrent, [batch * sequence, 2 * channels]),
      weight(`${linear}.weight`),
      {
        bias: weight(`${linear}.bias`),
        transposeB: true
      }
    );
    inspect?.(linear, reshape(projected, [batch, sequence, channels]));
    const restored = ops.copy(reshape(projected, [1, batch, sequence, channels]), {
      permutation: back
    });
    x = ops.add(restored, residual);
    ops.boundary(`${prefix}.path.${index}`);
  });
  return x;
}

/** @type {Map<string, Float32Array>} */
const dftMatrices = new Map();

/**
 * Real DFT along `frames` as a matrix, "ortho" scaled: forward [frames, 2 * bins] (cosines,
 * then minus sines), inverse [2 * bins, frames] (real rows, then imaginary rows). The inverse
 * ignores the imaginary parts of DC and Nyquist, like irfft.
 * @param {number} frames even
 * @param {boolean} inverse
 */
export function dftMatrix(frames, inverse) {
  const key = `${frames}:${inverse}`;
  const cached = dftMatrices.get(key);
  if (cached) return cached;
  const bins = frames / 2 + 1;
  const scale = 1 / Math.sqrt(frames);
  const matrix = new Float32Array(frames * 2 * bins);
  for (let frame = 0; frame < frames; frame++) {
    for (let bin = 0; bin < bins; bin++) {
      // (bin * frame) mod frames keeps the angle exact for large indices
      const angle = (2 * Math.PI * ((bin * frame) % frames)) / frames;
      if (inverse) {
        const weight = bin === 0 || bin === bins - 1 ? scale : 2 * scale;
        matrix[bin * frames + frame] = weight * Math.cos(angle);
        matrix[(bins + bin) * frames + frame] = -weight * Math.sin(angle);
      } else {
        matrix[frame * 2 * bins + bin] = scale * Math.cos(angle);
        matrix[frame * 2 * bins + bins + bin] = -scale * Math.sin(angle);
      }
    }
  }
  dftMatrices.set(key, matrix);
  return matrix;
}

/**
 * FeatureConversion: rfft along frames with real and imaginary parts stacked as channels
 * ([1, C, F, T] -> [1, 2C, F, T/2 + 1]), or its inverse.
 * @param {Ops} ops
 * @param {Tensor} input
 * @param {boolean} inverse
 */
export function featureConversion(ops, input, inverse) {
  const [, channels, frequencies, length] = input.shape;
  if (!inverse) {
    const bins = length / 2 + 1;
    const matrix = ops.constant(`dft:${length}`, [length, 2 * bins], () =>
      dftMatrix(length, false)
    );
    const spectra = ops.gemm(reshape(input, [channels * frequencies, length]), matrix);
    // [C, F, 2, bins] -> [2, C, F, bins]: real channels, then imaginary channels
    const stacked = ops.copy(reshape(spectra, [channels, frequencies, 2, bins]), {
      permutation: [2, 0, 1, 3]
    });
    return reshape(stacked, [1, 2 * channels, frequencies, bins]);
  }
  const half = channels / 2;
  const frames = 2 * (length - 1);
  const matrix = ops.constant(`idft:${frames}`, [2 * length, frames], () =>
    dftMatrix(frames, true)
  );
  // [2, C/2, F, bins] -> [C/2, F, 2, bins]: each row holds its real then imaginary parts
  const rows = ops.copy(reshape(input, [2, half, frequencies, length]), {
    permutation: [1, 2, 0, 3]
  });
  const signal = ops.gemm(reshape(rows, [half * frequencies, 2 * length]), matrix);
  return reshape(signal, [1, half, frequencies, frames]);
}

/**
 * SeparationNet: six dual-path layers, each followed by a feature conversion
 * (into the frequency domain after even layers, back after odd ones).
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {Tensor} input [1, channels, frequencies, frames]
 * @param {(name: string, tensor: Tensor) => void} [inspect]
 */
export function separationNet(ops, weight, input, inspect) {
  let x = input;
  for (let layer = 0; layer < 6; layer++) {
    x = dualPath(ops, weight, `separation_net.dp_modules.${layer}`, x, inspect);
    inspect?.(`separation_net.dp_modules.${layer}`, x);
    x = featureConversion(ops, x, layer % 2 === 1);
    inspect?.(`separation_net.feature_conversion.${layer}`, x);
  }
  return x;
}

/**
 * FusionLayer: adds the encoder's skip, mixes with a 3x3 convolution and gates the result with a
 * GLU. The original repeats the channels before a 2C -> 2C convolution; the folded weights
 * (tools/stems/weights.py) give the same result as a C -> 2C convolution.
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {string} prefix e.g. 'decoder.0.0'
 * @param {Tensor} input [1, channels, frequencies, frames]
 * @param {Tensor} skip same shape
 */
function fusionLayer(ops, weight, prefix, input, skip) {
  const sum = ops.add(input, skip);
  const mixed = ops.conv2d(
    sum,
    weight(`${prefix}.conv.folded_weight`),
    weight(`${prefix}.conv.bias`),
    {
      padding: [1, 1]
    }
  );
  return ops.glu(mixed);
}

/**
 * SUlayer: each band up-sampled by its own transposed convolution, trimmed symmetrically to
 * its length before the encoder's down-sampling, and the bands joined again.
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {string} prefix e.g. 'decoder.0.1'
 * @param {Tensor} input [1, channels, rows, frames]
 * @param {number[]} lengths rows of each band in the input
 * @param {number[]} originalLengths rows of each band in the output
 */
function suLayer(ops, weight, prefix, input, lengths, originalLengths) {
  const [, channels, , frames] = input.shape;
  const [, outChannels] = weight(`${prefix}.convtrs.0.weight`).shape;
  const total = originalLengths.reduce((sum, length) => sum + length, 0);
  const result = ops.empty([1, outChannels, total, frames]);
  let start = 0;
  let at = 0;
  BANDS.forEach(({ stride }, index) => {
    const part = ops.copy(input, {
      start: [0, 0, start, 0],
      size: [1, channels, lengths[index], frames]
    });
    const name = `${prefix}.convtrs.${index}`;
    const upsampled = ops.convTranspose(
      part,
      weight(`${name}.weight`),
      weight(`${name}.bias`),
      stride
    );
    const length = originalLengths[index];
    const trim = Math.floor(Math.abs(length - upsampled.shape[2]) / 2);
    ops.copy(upsampled, {
      start: [0, 0, trim, 0],
      size: [1, outChannels, length, frames],
      target: result,
      at: [0, 0, at, 0]
    });
    start += lengths[index];
    at += length;
  });
  return result;
}

/**
 * Decoder: from the deepest level up, a FusionLayer with that level's skip, then an SUlayer.
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {Tensor} input the separation network's output
 * @param {{ skip: Tensor, lengths: number[], originalLengths: number[] }[]} levels encoder
 *   levels, shallowest first
 * @param {(name: string, tensor: Tensor) => void} [inspect]
 */
export function decoder(ops, weight, input, levels, inspect) {
  let x = input;
  for (let index = 0; index < levels.length; index++) {
    const { skip, lengths, originalLengths } = levels[levels.length - 1 - index];
    x = fusionLayer(ops, weight, `decoder.${index}.0`, x, skip);
    inspect?.(`decoder.${index}.0`, x);
    x = suLayer(ops, weight, `decoder.${index}.1`, x, lengths, originalLengths);
    inspect?.(`decoder.${index}.1`, x);
    ops.boundary(`decoder.${index}`);
  }
  return x;
}

/**
 * The whole network on one chunk's spectrum: [1, 4, bins, frames] (left re, left im, right re,
 * right im) -> [1, 16, bins, frames] (channel 4 * stem + 2 * audio channel + re/im).
 * @param {Ops} ops
 * @param {Weights} weight
 * @param {Tensor} spectrum
 * @param {(name: string, tensor: Tensor) => void} [inspect]
 */
export function forward(ops, weight, spectrum, inspect) {
  const { result: normalized, stats } = ops.standardize(spectrum);
  const levels = [];
  let x = normalized;
  for (let index = 0; index < 3; index++) {
    const level = sdBlock(ops, weight, `encoder.${index}`, x, inspect);
    inspect?.(`encoder.${index}`, level.output);
    ops.boundary(`encoder.${index}`);
    levels.push(level);
    x = level.output;
  }
  x = separationNet(ops, weight, x, inspect);
  x = decoder(ops, weight, x, levels, inspect);
  return ops.restore(x, stats, spectrum.shape);
}
