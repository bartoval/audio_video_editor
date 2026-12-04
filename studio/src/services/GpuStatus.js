// @ts-check

/**
 * What the GPU does for Studio in this browser: WebGPU (stem separation needs it) and video
 * decoding in hardware (thumbnails and scene detection go faster with it).
 *
 * @typedef {'on' | 'software' | 'disabled' | 'unsupported'} WebGpuState
 *   software: only a CPU fallback adapter; disabled: the API is there but gives no adapter
 *   (turned off, or the GPU is blocklisted); unsupported: no WebGPU in this browser
 * @typedef {{ webgpu: WebGpuState, adapter: string, videoDecode: 'hardware' | 'software' | 'unknown' }} GpuStatus
 */

/** H.264 High: the codec most videos use */
const H264 = 'avc1.640028';

/** @returns {Promise<{ webgpu: WebGpuState, adapter: string }>} */
const webgpu = async () => {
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
};

/** @returns {Promise<GpuStatus['videoDecode']>} */
const videoDecode = async () => {
  if (typeof VideoDecoder === 'undefined') return 'unknown';

  try {
    const { supported } = await VideoDecoder.isConfigSupported({
      codec: H264,
      hardwareAcceleration: 'prefer-hardware'
    });

    return supported ? 'hardware' : 'software';
  } catch {
    return 'unknown';
  }
};

/**
 * Ask the browser once what the GPU can do here
 * @returns {Promise<GpuStatus>}
 */
export async function gpuStatus() {
  const [gpu, decode] = await Promise.all([webgpu(), videoDecode()]);

  return { ...gpu, videoDecode: decode };
}
