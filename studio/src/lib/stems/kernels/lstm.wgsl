// One time step of a bidirectional LSTM (PyTorch gates i, f, g, o), as one tiled matrix product
// with the cell update fused in (ADR 011). Workgroup z is the direction: forward at `step`,
// backward at sequence - 1 - step. For each batch item the row is [x_t, h_(t-1)], and
// weight[direction] is [inputs + hidden, 4 * hidden] with column unit * 4 + gate, so the 4 x 4
// block of an invocation holds the four gates of one unit for four items: it updates their
// cells (in place) and writes the hidden states to the batch-first output
// [batch, sequence, 2 * hidden], where the next step reads them as h_(t-1).

struct Params {
  step: u32,
  sequence: u32,
  batch: u32,
  inputs: u32,
  hidden: u32,
}

@group(0) @binding(0) var<uniform> params: Params;
@group(0) @binding(1) var<storage, read> input: array<f32>;
@group(0) @binding(2) var<storage, read> weight: array<f32>;
@group(0) @binding(3) var<storage, read> bias: array<f32>;
@group(0) @binding(4) var<storage, read_write> cell: array<f32>;
@group(0) @binding(5) var<storage, read_write> output: array<f32>;

const TILE = 64u;
const STEP = 16u;

var<workgroup> tileA: array<array<f32, 64>, 16>; // [k][item]
var<workgroup> tileB: array<array<f32, 64>, 16>; // [k][column]

fn sigmoid(x: f32) -> f32 {
  return 1.0 / (1.0 + exp(-x));
}

fn positionOf(direction: u32, step: u32) -> u32 {
  if (direction == 1u) {
    return params.sequence - 1u - step;
  }
  return step;
}

// [x_t, h_(t-1)] of one item; h_(t-1) is zero before the first step
fn readRow(direction: u32, item: u32, k: u32) -> f32 {
  if (item >= params.batch || k >= params.inputs + params.hidden) {
    return 0.0;
  }
  if (k < params.inputs) {
    return input[(item * params.sequence + positionOf(direction, params.step)) * params.inputs + k];
  }
  if (params.step == 0u) {
    return 0.0;
  }
  let previous = positionOf(direction, params.step - 1u);
  return output[(item * params.sequence + previous) * 2u * params.hidden + direction * params.hidden + k - params.inputs];
}

@compute @workgroup_size(16, 16)
fn main(@builtin(workgroup_id) group: vec3<u32>, @builtin(local_invocation_id) local: vec3<u32>) {
  let direction = group.z;
  let firstItem = group.y * TILE;
  let firstColumn = group.x * TILE;
  let columns = 4u * params.hidden;
  let depth = params.inputs + params.hidden;
  let weightBase = direction * depth * columns;
  let flat = local.y * 16u + local.x;
  var sums: array<array<f32, 4>, 4>;

  for (var k0 = 0u; k0 < depth; k0 += STEP) {
    for (var load = 0u; load < 4u; load++) {
      let slot = flat + load * 256u;
      let k = slot / TILE;
      let offset = slot % TILE;
      tileA[k][offset] = readRow(direction, firstItem + offset, k0 + k);
      var value = 0.0;
      if (k0 + k < depth) {
        value = weight[weightBase + (k0 + k) * columns + firstColumn + offset];
      }
      tileB[k][offset] = value;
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

  // Columns firstColumn + local.x * 4 .. + 3 are the gates i, f, g, o of one unit
  let unit = (firstColumn + local.x * 4u) / 4u;
  let biasBase = direction * columns + unit * 4u;
  let position = positionOf(direction, params.step);
  for (var i = 0u; i < 4u; i++) {
    let item = firstItem + local.y * 4u + i;
    if (item >= params.batch) {
      continue;
    }
    let inputGate = sigmoid(sums[i][0] + bias[biasBase]);
    let forgetGate = sigmoid(sums[i][1] + bias[biasBase + 1u]);
    let candidate = tanh(sums[i][2] + bias[biasBase + 2u]);
    let outputGate = sigmoid(sums[i][3] + bias[biasBase + 3u]);
    let state = (direction * params.batch + item) * params.hidden + unit;
    let memory = forgetGate * cell[state] + inputGate * candidate;
    cell[state] = memory;
    output[(item * params.sequence + position) * 2u * params.hidden + direction * params.hidden + unit] =
      outputGate * tanh(memory);
  }
}
