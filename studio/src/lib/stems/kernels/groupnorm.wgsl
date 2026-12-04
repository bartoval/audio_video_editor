// Normalization of each item of [items, channels, spatial] over all its channels and positions.
// Statistics in two dispatches, so that large items spread over many workgroups:
// `slice` runs one workgroup per (slice, item) and writes the slice's count, mean and sum of
// squared deviations; `combine` runs one workgroup per item and merges them (Chan et al.) into
// the item's mean and (biased) variance.
// `apply`: GroupNorm(1, channels), (x - mean) / sqrt(variance + eps), then scaled per channel.
// `standardize`: SCNet's input normalization, (x - mean) / (eps + unbiased std).
// `restore`: SCNet's output, x * unbiased std + mean, with the stats of the input; the output
// can hold more values per item than the input (channels * spatial still describe the input).

struct Params {
  items: u32,
  channels: u32,
  spatial: u32,
  total: u32,
  slices: u32,
  sliceSize: u32,
  eps: f32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> input: array<f32>;
@group(0) @binding(2) var<storage, read_write> stats: array<f32>;
@group(0) @binding(3) var<storage, read> weight: array<f32>;
@group(0) @binding(4) var<storage, read> bias: array<f32>;
@group(0) @binding(5) var<storage, read_write> output: array<f32>;
@group(0) @binding(6) var<storage, read_write> slices: array<f32>;

var<workgroup> partial: array<f32, 256>;

fn workgroupSum(local: u32, value: f32) -> f32 {
  partial[local] = value;
  workgroupBarrier();
  for (var step = 128u; step > 0u; step >>= 1u) {
    if (local < step) {
      partial[local] += partial[local + step];
    }
    workgroupBarrier();
  }
  let sum = partial[0];
  workgroupBarrier();
  return sum;
}

@compute @workgroup_size(256)
fn slice(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let count = params.channels * params.spatial;
  let first = group.x * params.sliceSize;
  let last = min(first + params.sliceSize, count);
  let base = group.y * count;
  // Two passes (mean, then squared deviations) for precision
  var sum = 0.0;
  for (var i = first + local; i < last; i += 256u) {
    sum += input[base + i];
  }
  let size = f32(last - first);
  let mean = workgroupSum(local, sum) / size;
  var squares = 0.0;
  for (var i = first + local; i < last; i += 256u) {
    let deviation = input[base + i] - mean;
    squares += deviation * deviation;
  }
  let deviations = workgroupSum(local, squares);
  if (local == 0u) {
    let at = 3u * (group.y * params.slices + group.x);
    slices[at] = size;
    slices[at + 1u] = mean;
    slices[at + 2u] = deviations;
  }
}

@compute @workgroup_size(256)
fn combine(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_index) local: u32) {
  let base = 3u * group.x * params.slices;
  let count = f32(params.channels * params.spatial);
  var weighted = 0.0;
  for (var s = local; s < params.slices; s += 256u) {
    weighted += slices[base + 3u * s] * slices[base + 3u * s + 1u];
  }
  let mean = workgroupSum(local, weighted) / count;
  var deviations = 0.0;
  for (var s = local; s < params.slices; s += 256u) {
    let shift = slices[base + 3u * s + 1u] - mean;
    deviations += slices[base + 3u * s + 2u] + slices[base + 3u * s] * shift * shift;
  }
  let variance = workgroupSum(local, deviations) / count;
  if (local == 0u) {
    stats[2u * group.x] = mean;
    stats[2u * group.x + 1u] = variance;
  }
}

@compute @workgroup_size(256)
fn apply(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = id.x + id.y * workgroups.x * 256u;
  if (index >= params.total) {
    return;
  }
  let channel = (index / params.spatial) % params.channels;
  let item = index / (params.spatial * params.channels);
  let normalized = (input[index] - stats[2u * item]) * inverseSqrt(stats[2u * item + 1u] + params.eps);
  output[index] = normalized * weight[channel] + bias[channel];
}

@compute @workgroup_size(256)
fn standardize(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = id.x + id.y * workgroups.x * 256u;
  if (index >= params.total) {
    return;
  }
  let item = index / (params.spatial * params.channels);
  let count = f32(params.channels * params.spatial);
  let deviation = sqrt(stats[2u * item + 1u] * count / (count - 1.0));
  output[index] = (input[index] - stats[2u * item]) / (params.eps + deviation);
}

@compute @workgroup_size(256)
fn restore(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = id.x + id.y * workgroups.x * 256u;
  if (index >= params.total) {
    return;
  }
  let item = index / (params.total / params.items);
  let count = f32(params.channels * params.spatial);
  let deviation = sqrt(stats[2u * item + 1u] * count / (count - 1.0));
  output[index] = input[index] * deviation + stats[2u * item];
}
