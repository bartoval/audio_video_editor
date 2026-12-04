// Tiled matrix product: output[m, n] = sum over k of a[m, k] * b(k, n) + bias[n].
// b is [k, n] row-major, or [n, k] when transposeB is set (PyTorch Linear weights).
// Each workgroup computes a 64 x 64 tile, each invocation a 4 x 4 block of it.

struct Params {
  rows: u32,
  columns: u32,
  depth: u32,
  transposeB: u32,
  hasBias: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> a: array<f32>;
@group(0) @binding(2) var<storage, read> b: array<f32>;
@group(0) @binding(3) var<storage, read> bias: array<f32>;
@group(0) @binding(4) var<storage, read_write> output: array<f32>;

const TILE = 64u;
const STEP = 16u;

var<workgroup> tileA: array<array<f32, 64>, 16>; // [k][m]
var<workgroup> tileB: array<array<f32, 64>, 16>; // [k][n]

fn readA(row: u32, k: u32) -> f32 {
  if (row >= params.rows || k >= params.depth) {
    return 0.0;
  }
  return a[row * params.depth + k];
}

fn readB(k: u32, column: u32) -> f32 {
  if (k >= params.depth || column >= params.columns) {
    return 0.0;
  }
  if (params.transposeB == 1u) {
    return b[column * params.depth + k];
  }
  return b[k * params.columns + column];
}

@compute @workgroup_size(16, 16)
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) local: vec3<u32>) {
  let firstRow = group.y * TILE;
  let firstColumn = group.x * TILE;
  let flat = local.y * 16u + local.x;
  var sums: array<array<f32, 4>, 4>;

  for (var k0 = 0u; k0 < params.depth; k0 += STEP) {
    // 256 invocations load the 16 x 64 slices of both tiles, 4 values each
    for (var load = 0u; load < 4u; load++) {
      let slot = flat + load * 256u;
      let k = slot / TILE;
      let offset = slot % TILE;
      tileA[k][offset] = readA(firstRow + offset, k0 + k);
      tileB[k][offset] = readB(k0 + k, firstColumn + offset);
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

  for (var i = 0u; i < 4u; i++) {
    let row = firstRow + local.y * 4u + i;
    if (row >= params.rows) {
      continue;
    }
    for (var j = 0u; j < 4u; j++) {
      let column = firstColumn + local.x * 4u + j;
      if (column >= params.columns) {
        continue;
      }
      var value = sums[i][j];
      if (params.hasBias == 1u) {
        value += bias[column];
      }
      output[row * params.columns + column] = value;
    }
  }
}
