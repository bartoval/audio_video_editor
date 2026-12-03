// ConvTranspose2d with a (kernel x 1) kernel and stride (stride x 1), PyTorch layout:
// input [1, inChannels, inHeight, width], weight [inChannels, outChannels, kernel, 1],
// output [1, outChannels, (inHeight - 1) * stride + kernel, width]. One invocation per output:
// it gathers every (input row, tap) pair with row * stride + tap = output row.

struct Params {
  inChannels: u32,
  inHeight: u32,
  width: u32,
  outChannels: u32,
  outHeight: u32,
  kernel: u32,
  stride: u32,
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
  let column = index % params.width;
  let row = (index / params.width) % params.outHeight;
  let outChannel = index / (params.width * params.outHeight);
  var sum = bias[outChannel];
  for (var tap = 0u; tap < params.kernel; tap++) {
    if (tap > row || (row - tap) % params.stride != 0u) {
      continue;
    }
    let inRow = (row - tap) / params.stride;
    if (inRow >= params.inHeight) {
      continue;
    }
    for (var channel = 0u; channel < params.inChannels; channel++) {
      sum += input[(channel * params.inHeight + inRow) * params.width + column] *
        weight[(channel * params.outChannels + outChannel) * params.kernel + tap];
    }
  }
  output[index] = sum;
}
