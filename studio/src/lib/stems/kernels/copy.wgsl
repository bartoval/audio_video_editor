// Strided copy of a 4-D region: permute, slice, and write into a slice (concatenation).
// Element (a, b, c, d) of `shape` goes from inOffset + dot(coords, inStrides)
// to outOffset + dot(coords, outStrides). Offsets and strides are in elements.

struct Params {
  shape: vec4<u32>,
  inStrides: vec4<u32>,
  outStrides: vec4<u32>,
  inOffset: u32,
  outOffset: u32,
  total: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> input: array<f32>;
@group(0) @binding(2) var<storage, read_write> output: array<f32>;

@compute @workgroup_size(256)
fn main(@builtin(global_invocation_id) id: vec3<u32>, @builtin(num_workgroups) workgroups: vec3<u32>) {
  let index = id.x + id.y * workgroups.x * 256u;
  if (index >= params.total) {
    return;
  }
  let shape = params.shape;
  let coords = vec4<u32>(
    index / (shape.y * shape.z * shape.w),
    (index / (shape.z * shape.w)) % shape.y,
    (index / shape.w) % shape.z,
    index % shape.w
  );
  let source = params.inOffset + dot(coords, params.inStrides);
  let destination = params.outOffset + dot(coords, params.outStrides);
  output[destination] = input[source];
}
