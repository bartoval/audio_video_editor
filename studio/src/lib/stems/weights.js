// @ts-check
import { uploadTensor } from './gpu';

/**
 * @typedef {{ source?: string, dtype?: 'float32' | 'float16', align: number, bytes: number,
 *   tensors: Record<string, { offset: number, shape: number[] }> }} WeightsManifest
 * @typedef {(name: string) => import('./gpu').Tensor} Weights
 */

/** @type {Float32Array | null} float16 bit pattern -> value */
let halves = null;

/** Every float16 value, indexed by its bits. */
function halfTable() {
  if (halves) return halves;
  halves = new Float32Array(65536);
  for (let bits = 0; bits < 65536; bits++) {
    const sign = bits & 0x8000 ? -1 : 1;
    const exponent = (bits >> 10) & 0x1f;
    const fraction = bits & 0x3ff;
    halves[bits] =
      exponent === 0
        ? sign * 2 ** -14 * (fraction / 1024)
        : exponent === 31
          ? fraction
            ? NaN
            : sign * Infinity
          : sign * 2 ** (exponent - 15) * (1 + fraction / 1024);
  }
  return halves;
}

/**
 * Puts the weights file (tools/stems/weights.py) in one GPU buffer as float32; the result gives
 * a tensor view of it by name. A float16 file is widened on the CPU, its offsets doubled (still
 * aligned for WebGPU).
 * @param {GPUDevice} device
 * @param {WeightsManifest} manifest
 * @param {ArrayBuffer} data
 * @returns {Weights}
 */
export function loadWeights(device, manifest, data) {
  const half = manifest.dtype === 'float16';
  const values = half ? new Uint16Array(data) : null;
  const floats = values ? new Float32Array(values.length) : new Float32Array(data);
  if (values) {
    const table = halfTable();
    for (let index = 0; index < values.length; index++) floats[index] = table[values[index]];
  }
  const { buffer } = uploadTensor(device, [floats.length], floats);
  return name => {
    const entry = manifest.tensors[name];
    if (!entry) throw new Error(`Missing weight: ${name}`);
    return { buffer, offset: half ? 2 * entry.offset : entry.offset, shape: entry.shape };
  };
}
