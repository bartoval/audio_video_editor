// @ts-check
/**
 * The models on this device (ADR 010, section 6; ADR 026): downloaded once from where they are
 * published, checked against their SHA-256, and kept in the origin private file system (OPFS).
 * A file that is incomplete or does not match is never used.
 */
import manifest, { SHA256 } from './scnet-large.manifest';

/** @typedef {{ name: string, bytes: number, sha256: string }} Model */

/** The GPU's model: SCNet-large, fp16 weights (ADR 011, section 7), with their manifest. */
export const SCNET_LARGE = Object.freeze({
  name: 'scnet-large-f16-v1',
  bytes: manifest.bytes,
  sha256: SHA256,
  manifest
});

/** The CPU's model: HT Demucs v4 exported to ONNX, smank/htdemucs-onnx (ADR 026). */
export const HTDEMUCS = Object.freeze({
  name: 'htdemucs-v4-onnx',
  bytes: 304321552,
  sha256: 'd2b401f322558cd57d67a752ed7be3fa55178a0626011eda8ac7bb74e17280c0'
});

const FOLDER = 'models';

/** @param {ArrayBuffer} data */
async function sha256(data) {
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}

/** @param {boolean} create */
async function folder(create) {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(FOLDER, { create });
}

/**
 * The stored weights, or null when they are missing or do not match the model.
 * @param {Model} model
 * @returns {Promise<ArrayBuffer | null>}
 */
async function readStored(model) {
  try {
    const handle = await (await folder(false)).getFileHandle(model.name);
    const file = await handle.getFile();
    if (file.size !== model.bytes) return null;
    const data = await file.arrayBuffer();
    return (await sha256(data)) === model.sha256 ? data : null;
  } catch {
    return null;
  }
}

/**
 * Whether the weights are already on this device (no download needed), told by their size
 * without reading them: loadModel() checks them and downloads them again if they do not match.
 * @param {Model} [model]
 */
export async function isModelStored(model = SCNET_LARGE) {
  try {
    const handle = await (await folder(false)).getFileHandle(model.name);
    return (await handle.getFile()).size === model.bytes;
  } catch {
    return false;
  }
}

/**
 * The model's weights: from this device, or downloaded from `url` first.
 * @param {string} url
 * @param {{ model?: Model, onProgress?: (received: number, total: number) => void,
 *   signal?: AbortSignal }} [options]
 * @returns {Promise<ArrayBuffer>}
 */
export async function loadModel(url, { model = SCNET_LARGE, onProgress, signal } = {}) {
  const stored = await readStored(model);
  if (stored) return stored;

  const response = await fetch(url, { signal });
  if (!response.ok || !response.body) throw new Error(`Model download failed: ${response.status}`);
  const data = new Uint8Array(model.bytes);
  let received = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (received + value.length > model.bytes)
      throw new Error('Model download is larger than expected');
    data.set(value, received);
    received += value.length;
    onProgress?.(received, model.bytes);
  }
  if (received !== model.bytes) throw new Error('Model download is incomplete');
  if ((await sha256(data.buffer)) !== model.sha256)
    throw new Error('Model download does not match');

  const handle = await (await folder(true)).getFileHandle(model.name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
  return data.buffer;
}

/** Removes the stored weights, e.g. to free space. @param {Model} [model] */
export async function removeModel(model = SCNET_LARGE) {
  try {
    await (await folder(false)).removeEntry(model.name);
  } catch {
    // nothing stored
  }
}
