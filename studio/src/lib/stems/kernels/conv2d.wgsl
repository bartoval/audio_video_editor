// Direct 2-D convolution, PyTorch layout: input [batch, inChannels, inHeight, inWidth],
// weight [outChannels, inChannels / groups, kernelHeight, kernelWidth], one invocation per output.
// Zero padding is implicit: taps outside the input are skipped.

struct Params {
  batch: u32,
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
  groups: u32,
  total: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> input: array<f32>;
@group(0) @binding(2) var<storage, read> weight: array<f32>;
@group(0) @binding(3) var<storage, read> bias: array<f32>;
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = id.x + id.y * workgroups.x * 256u;
  if (index >= params.total) {
    return;
  }
  let x = index % params.outWidth;
  let y = (index / params.outWidth) % params.outHeight;
  let outChannel = (index / (params.outWidth * params.outHeight)) % params.outChannels;
  let item = index / (params.outWidth * params.outHeight * params.outChannels);

  let groupIn = params.inChannels / params.groups;
  let firstIn = (outChannel / (params.outChannels / params.groups)) * groupIn;
  let plane = params.inHeight * params.inWidth;
  var sum = bias[outChannel];
  for (var channel = 0u; channel < groupIn; channel++) {
    let inBase = (item * params.inChannels + firstIn + channel) * plane;
    let weightBase = (outChannel * groupIn + channel) * params.kernelHeight * params.kernelWidth;
    for (var ky = 0u; ky < params.kernelHeight; ky++) {
      let row = i32(y * params.strideHeight + ky) - i32(params.padTop);
      if (row < 0 || row >= i32(params.inHeight)) {
        continue;
      }
      for (var kx = 0u; kx < params.kernelWidth; kx++) {
        let column = i32(x * params.strideWidth + kx) - i32(params.padLeft);
        if (column < 0 || column >= i32(params.inWidth)) {
          continue;
        }
        sum += input[inBase + u32(row) * params.inWidth + u32(column)] *
          weight[weightBase + ky * params.kernelWidth + kx];
      }
    }
  }
  output[index] = sum;
}
