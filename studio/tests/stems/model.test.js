import { describe, it, expect } from 'vitest';
import { readTensor, requestDevice } from '../../src/lib/stems/gpu';
import { forward } from '../../src/lib/stems/scnet';
import { difference, loadModelWeights, loadReference, runInspected } from './fixtures';

// fp32 with a different summation order than ONNX Runtime; the LSTM outputs drift up to ~2e-4
// through the 12 recurrent layers (tests/stems/separation.test.js, lstm.test.js)
const TOLERANCE = 5e-4;

describe('SCNet on WebGPU', () => {
  it('turns the reference spectrum into the reference stems, block by block', async () => {
    const device = await requestDevice();
    expect(device, 'WebGPU adapter').not.toBeNull();
    const errors = [];
    device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    const reference = await loadReference();
    const weight = await loadModelWeights(device);

    const input = [reference.shape('input.spectrum'), await reference.read('input.spectrum')];
    const blocks = await runInspected(device, [input], (ops, [spectrum], inspect) => {
      const stems = forward(ops, weight, spectrum, (name, tensor) =>
        inspect(`model.${name}`, tensor)
      );
      inspect('output.spectrum', stems);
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
