import { describe, it, expect } from 'vitest';
import { requestDevice } from '../../src/lib/stems/gpu';
import { createEngine } from '../../src/lib/stems/engine';
import { BINS } from '../../src/lib/stems/spectrogram';
import { loadModelWeights } from './fixtures';

// One 20 s chunk at 44.1 kHz: SCNet's padding gives 864 STFT frames
const FRAMES = 864;

describe('SCNet on WebGPU, timing', () => {
  it('reports the time, GPU memory and kernels of one 20 s chunk', async () => {
    const device = await requestDevice();
    expect(device, 'WebGPU adapter').not.toBeNull();
    const errors = [];
    device.addEventListener('uncapturederror', event => errors.push(event.error.message));
    const engine = createEngine(device, await loadModelWeights(device));
    const spectrum = new Float32Array(4 * BINS * FRAMES).map(() => Math.random() - 0.5);

    let start = performance.now();
    await engine.prepare(FRAMES);
    const compileMs = Math.round(performance.now() - start);

    const run = async () => {
      const slices = {};
      let last = performance.now();
      const begin = last;
      const stems = await engine.runChunk(spectrum, FRAMES, {
        onSlice: label => {
          const now = performance.now();
          slices[label] = Math.round(now - last);
          last = now;
        }
      });
      return {
        ms: Math.round(performance.now() - begin),
        nonZero: stems.some(value => value !== 0),
        slices
      };
    };
    const first = await run();
    const second = await run();

    start = performance.now();
    await engine.runChunk(spectrum, FRAMES, { profile: true });
    const kernels = engine.timings();

    const memoryMB = Math.round(engine.memoryBytes / 2 ** 20);
    console.log(
      JSON.stringify({
        compileMs,
        memoryMB,
        first: first.ms,
        second: second.ms,
        slices: second.slices,
        kernels
      })
    );
    expect(errors.slice(0, 3)).toEqual([]);
    expect(second.nonZero).toBe(true);
    engine.destroy();
  });
});
