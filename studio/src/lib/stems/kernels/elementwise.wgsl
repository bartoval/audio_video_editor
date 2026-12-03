// Element-wise operations, one invocation per output element.
// glu: input [items, 2 * channels, spatial] -> a * sigmoid(b), a and b the two channel halves.
// gelu (exact, erf), swish (x * sigmoid(x)): output = f(input).
// add: output = input + other. zero: output = 0.

struct Params {
  total: u32,
  channels: u32,
  spatial: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> input: array<f32>;
@group(0) @binding(2) var<storage, read_write> output: array<f32>;
@group(0) @binding(3) var<storage, read> other: array<f32>;

fn sigmoid(x: f32) -> f32 {
  return 1.0 / (1.0 + exp(-x));
}

// Abramowitz and Stegun 7.1.26: absolute error below 1.5e-7
fn erf(x: f32) -> f32 {
  let t = 1.0 / (1.0 + 0.3275911 * abs(x));
  let poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  return sign(x) * (1.0 - poly * exp(-x * x));
}

fn flatIndex(id: vec3<u32>, workgroups: vec3<u32>) -> u32 {
  return id.x + id.y * workgroups.x * 256u;
}

@compute @workgroup_size(256)
fn glu(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = flatIndex(id, workgroups);
  if (index >= params.total) {
    return;
  }
  let half = params.channels * params.spatial;
  let first = (index / half) * 2u * half + index % half;
  output[index] = input[first] * sigmoid(input[first + half]);
}

@compute @workgroup_size(256)
fn gelu(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = flatIndex(id, workgroups);
  if (index >= params.total) {
    return;
  }
  let x = input[index];
  output[index] = 0.5 * x * (1.0 + erf(x * 0.70710678118654752));
}

@compute @workgroup_size(256)
fn swish(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = flatIndex(id, workgroups);
  if (index >= params.total) {
    return;
  }
  let x = input[index];
  output[index] = x * sigmoid(x);
}

@compute @workgroup_size(256)
fn add(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = flatIndex(id, workgroups);
  if (index >= params.total) {
    return;
  }
  output[index] = input[index] + other[index];
}

@compute @workgroup_size(256)
fn zero(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = flatIndex(id, workgroups);
  if (index >= params.total) {
    return;
  }
  output[index] = 0.0;
}
