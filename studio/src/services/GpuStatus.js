// @ts-check

/**
 * What the GPU does for Studio in this browser: WebGPU, which runs stems on the GPU, faster than
 * on the CPU.
 *
 * @typedef {'on' | 'software' | 'disabled' | 'unsupported'} WebGpuState
 *   software: only a CPU fallback adapter; disabled: the API is there but gives no adapter
 *   (turned off, or the GPU is blocklisted); unsupported: no WebGPU in this browser
 * @typedef {{ webgpu: WebGpuState, adapter: string }} GpuStatus
 */

/**
 * Ask the browser once what the GPU can do here
 * @returns {Promise<GpuStatus>}
 */
export async function gpuStatus() {
  const gpu = globalThis.navigator?.gpu;

  if (!gpu) return { webgpu: 'unsupported', adapter: '' };

  try {
    const adapter = await gpu.requestAdapter();

    if (!adapter) return { webgpu: 'disabled', adapter: '' };

    /** @type {GPUAdapterInfo & { isFallbackAdapter?: boolean }} */
    const info = adapter.info;
    const name = info?.description || [info?.vendor, info?.architecture].filter(Boolean).join(' ');

    return { webgpu: info?.isFallbackAdapter ? 'software' : 'on', adapter: name };
  } catch {
    return { webgpu: 'disabled', adapter: '' };
  }
}
