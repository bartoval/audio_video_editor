import { describe, it, expect } from 'vitest';
import { readTensor, requestDevice } from '../../src/lib/stems/gpu';
import { difference, loadModelWeights, loadReference, runInspected } from './fixtures';

// ONNX Runtime's own LSTM is within ~5e-6 of a float64 LSTM on these inputs. Ours sums each
// step's 256-512 products sequentially in fp32, and is within ~2e-5 of it.
const TOLERANCE = 5e-5;

const LAYERS = [
  { layer: 0, path: 0 },
  { layer: 0, path: 1 },
  { layer: 3, path: 0 },
  { layer: 5, path: 1 }
];

describe('bidirectional LSTM on WebGPU', () => {
  it('matches the reference LSTM layers given the reference inputs', async () => {
    const device = await requestDevice();
    expect(device, 'WebGPU adapter').not.toBeNull();
    const reference = await loadReference();
    const weight = await loadModelWeights(device);

    const prefixes = LAYERS.map(({ layer }) => `separation_net.dp_modules.${layer}`);
    const inputs = [];
    for (const [index, { path }] of LAYERS.entries()) {
      const name = `model.${prefixes[index]}.norm_layers.${path}`;
      inputs.push([reference.shape(name), await reference.read(name)]);
    }
    const blocks = await runInspected(device, inputs, (ops, normalized, inspect) => {
      LAYERS.forEach(({ path }, index) => {
        const [, channels, frequencies, frames] = normalized[index].shape;
        // Frequency path: one sequence per frame; time path: one per frequency
        const [batch, sequence, permutation] =
          path === 0 ? [frames, frequencies, [0, 3, 2, 1]] : [frequencies, frames, [0, 2, 3, 1]];
        const sequences = ops.copy(normalized[index], { permutation });
        const lstm = `${prefixes[index]}.lstm_layers.${path}`;
        const output = ops.lstm(
          { ...sequences, shape: [batch, sequence, channels] },
          { weight: weight(`${lstm}.fused_weight`), bias: weight(`${lstm}.fused_bias`) }
        );
        inspect(`model.${lstm}`, output);
      });
    });

    for (const [name, output] of blocks) {
      const { absolute } = difference(await readTensor(device, output), await reference.read(name));
      console.log(JSON.stringify({ name, absolute }));
      expect(absolute, name).toBeLessThan(TOLERANCE);
    }
  });
});
