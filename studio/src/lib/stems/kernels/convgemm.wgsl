// 2-D convolution (groups = 1) as an implicit matrix product, PyTorch layout: input
// [batch, inChannels, inHeight, inWidth], weight [outChannels, inChannels * kernelHeight * kernelWidth].
// Rows are output channels, columns are output positions (all items), depth is input channel x tap.
// A column's tile is read from the input at the kernel's taps, so no patch matrix is built; taps
// outside the input read zero (padding). Each workgroup computes 64 channels x 64 positions.

struct Params {
  inChannels: u32,
  inHeight: u32,
  inWidth: u32,
  outChannels: u32,
  outHeight: u32,
  outWidth: u32,
  kernelHeight: u32,
  kernelWidth: u32,
  strideHeight: u32,
  strideWidth: u32,
  padTop: u32,
  padLeft: u32,
  positions: u32,
  depth: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> input: array<f32>;
@group(0) @binding(2) var<storage, read> weight: array<f32>;
@group(0) @binding(3) var<storage, read> bias: array<f32>;
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

const TILE = 64u;
const STEP = 16u;

var<workgroup> tileA: array<array<f32, 64>, 16>; // [k][output channel]
var<workgroup> tileB: array<array<f32, 64>, 16>; // [k][position]

fn readWeight(channel: u32, k: u32) -> f32 {
  if (channel >= params.outChannels || k >= params.depth) {
    return 0.0;
  }
  return weight[channel * params.depth + k];
}

// The input value that tap k of output position `column` reads, zero outside the input
fn readInput(k: u32, column: u32) -> f32 {
  if (k >= params.depth || column >= params.positions) {
    return 0.0;
  }
  let plane = params.outHeight * params.outWidth;
  let item = column / plane;
  let position = column % plane;
  let taps = params.kernelHeight * params.kernelWidth;
  let channel = k / taps;
  let tap = k % taps;
  let row = i32((position / params.outWidth) * params.strideHeight + tap / params.kernelWidth) - i32(params.padTop);
  let x = i32((position % params.outWidth) * params.strideWidth + tap % params.kernelWidth) - i32(params.padLeft);
  if (row < 0 || row >= i32(params.inHeight) || x < 0 || x >= i32(params.inWidth)) {
    return 0.0;
  }
  return input[((item * params.inChannels + channel) * params.inHeight + u32(row)) * params.inWidth + u32(x)];
}

@compute @workgroup_size(16, 16)
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) local: vec3<u32>) {
  let firstChannel = group.y * TILE;
  let firstColumn = group.x * TILE;
  let flat = local.y * 16u + local.x;
  var sums: array<array<f32, 4>, 4>;

  for (var k0 = 0u; k0 < params.depth; k0 += STEP) {
    for (var load = 0u; load < 4u; load++) {
      let slot = flat + load * 256u;
      // Weights: consecutive invocations read consecutive k of one channel
      tileA[slot % STEP][slot / STEP] = readWeight(firstChannel + slot / STEP, k0 + slot % STEP);
      // Input: consecutive invocations read consecutive positions of one tap
      tileB[slot / TILE][slot % TILE] = readInput(k0 + slot / TILE, firstColumn + slot % TILE);
    }
    workgroupBarrier();
    for (var k = 0u; k < STEP; k++) {
      for (var i = 0u; i < 4u; i++) {
        let valueA = tileA[k][local.y * 4u + i];
        for (var j = 0u; j < 4u; j++) {
          sums[i][j] += valueA * tileB[k][local.x * 4u + j];
        }
      }
    }
    workgroupBarrier();
  }

  let plane = params.outHeight * params.outWidth;
  for (var i = 0u; i < 4u; i++) {
    let channel = firstChannel + local.y * 4u + i;
    if (channel >= params.outChannels) {
      continue;
    }
    for (var j = 0u; j < 4u; j++) {
      let column = firstColumn + local.x * 4u + j;
      if (column >= params.positions) {
        continue;
      }
      let item = column / plane;
      output[(item * params.outChannels + channel) * plane + column % plane] = sums[i][j] + bias[channel];
    }
  }
}
