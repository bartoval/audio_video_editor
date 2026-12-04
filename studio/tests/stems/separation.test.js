import { describe, it, expect } from 'vitest';
import { readTensor, requestDevice } from '../../src/lib/stems/gpu';
import { separationNet } from '../../src/lib/stems/scnet';
import { difference, loadModelWeights, loadReference, runInspected } from './fixtures';

// fp32 with a different summation order than ONNX Runtime; through 12 recurrent layers the
// LSTM outputs drift up to ~2e-4 (each LSTM alone: tests/stems/lstm.test.js)
const TOLERANCE = 5e-4;

describe('SCNet separation network on WebGPU', () => {
  it('matches the reference block by block, from the reference encoder output', async () => {
    const device = await requestDevice();
    expect(device, 'WebGPU adapter').not.toBeNull();
    const errors = [];
    device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    const reference = await loadReference();
    const weight = await loadModelWeights(device);
    const input = [reference.shape('model.encoder.2'), await reference.read('model.encoder.2')];
    const blocks = await runInspected(device, [input], (ops, [encoded], inspect) => {
      separationNet(ops, weight, encoded, (name, tensor) => inspect(`model.${name}`, tensor));
    });
    expect(errors.slice(0, 3)).toEqual([]);

    const report = [];
    for (const [name, tensor] of blocks) {
      const expected = await reference.read(name);
      const actual = await readTensor(device, tensor);
      report.push({ name, ...difference(actual, expected) });
    }
    console.log(report.map(row => JSON.stringify(row)).join('\n'));
    for (const { name, relative } of report) expect(relative, name).toBeLessThan(TOLERANCE);
  });
});
