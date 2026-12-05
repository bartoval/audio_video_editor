import { describe, it, expect, vi, afterEach } from 'vitest';
import { gpuStatus } from '../GpuStatus';

/** A browser whose WebGPU gives this adapter (or none) */
const browser = gpu => vi.stubGlobal('navigator', { ...navigator, gpu });

const adapter = info => ({ requestAdapter: async () => ({ info }) });

describe('gpuStatus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('names the GPU when WebGPU has an adapter', async () => {
    browser(adapter({ vendor: 'nvidia', architecture: 'ada', description: '' }));

    expect(await gpuStatus()).toEqual({ webgpu: 'on', adapter: 'nvidia ada' });
  });

  it('tells a CPU fallback adapter apart from a GPU', async () => {
    browser(adapter({ description: 'SwiftShader', isFallbackAdapter: true }));

    expect(await gpuStatus()).toEqual({ webgpu: 'software', adapter: 'SwiftShader' });
  });

  it('reports WebGPU off when the browser gives no adapter or fails to', async () => {
    browser({ requestAdapter: async () => null });
    expect((await gpuStatus()).webgpu).toBe('disabled');

    browser({ requestAdapter: () => Promise.reject(new Error('blocked')) });
    expect((await gpuStatus()).webgpu).toBe('disabled');
  });

  it('reports a browser without WebGPU', async () => {
    browser(undefined);

    expect(await gpuStatus()).toEqual({ webgpu: 'unsupported', adapter: '' });
  });
});
