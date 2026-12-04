import { describe, it, expect, vi, afterEach } from 'vitest';
import { gpuStatus } from '../GpuStatus';

/** A browser whose WebGPU gives this adapter (or none) and whose decoder says this */
const browser = ({ gpu, hardwareDecode }) => {
  vi.stubGlobal('navigator', { ...navigator, gpu });
  vi.stubGlobal('VideoDecoder', {
    isConfigSupported: vi.fn(async config => ({
      supported: config.hardwareAcceleration === 'prefer-hardware' ? hardwareDecode : true
    }))
  });
};

const adapter = info => ({ requestAdapter: async () => ({ info }) });

describe('gpuStatus', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('names the GPU when WebGPU has an adapter, and tells hardware video decoding', async () => {
    browser({
      gpu: adapter({ vendor: 'nvidia', architecture: 'ada', description: '' }),
      hardwareDecode: true
    });

    expect(await gpuStatus()).toEqual({
      webgpu: 'on',
      adapter: 'nvidia ada',
      videoDecode: 'hardware'
    });
  });

  it('tells a CPU fallback adapter apart from a GPU', async () => {
    browser({
      gpu: adapter({ description: 'SwiftShader', isFallbackAdapter: true }),
      hardwareDecode: false
    });

    expect(await gpuStatus()).toEqual({
      webgpu: 'software',
      adapter: 'SwiftShader',
      videoDecode: 'software'
    });
  });

  it('reports WebGPU off when the browser gives no adapter or fails to', async () => {
    browser({ gpu: { requestAdapter: async () => null }, hardwareDecode: false });
    expect((await gpuStatus()).webgpu).toBe('disabled');

    browser({
      gpu: { requestAdapter: () => Promise.reject(new Error('blocked')) },
      hardwareDecode: false
    });
    expect((await gpuStatus()).webgpu).toBe('disabled');
  });

  it('reports a browser without WebGPU or WebCodecs', async () => {
    vi.stubGlobal('navigator', { ...navigator, gpu: undefined });
    vi.stubGlobal('VideoDecoder', undefined);

    expect(await gpuStatus()).toEqual({
      webgpu: 'unsupported',
      adapter: '',
      videoDecode: 'unknown'
    });
  });
});
