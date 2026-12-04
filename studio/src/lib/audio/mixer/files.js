// @ts-check
/**
 * The conformed files as the mixer's workers read them (ADR 016, section 3): opened without an
 * exclusive lock, read as float32 frames at their place in the file. Shared by the reader worker
 * (playback) and the export worker. Workers only: FileReaderSync and sync access handles exist
 * nowhere else.
 */
import { readMethod } from './rings.js';

const FOLDER = 'audio';
const CONFORMED = 'conformed';

/** FileReaderSync, a worker's own (not in the page's types) */
const SyncReader = /** @type {any} */ (globalThis).FileReaderSync;

/**
 * @typedef {'sync' | 'reader' | 'slice'} ReadMethod
 *
 * @typedef {Object} OpenFile
 * @property {number} channels
 * @property {ReadMethod} method
 * @property {any} [handle] - a read-only sync access handle ('sync')
 * @property {File} [file] - else the file, read by slices
 */

/** Whether two read-only sync access handles open on one file here: then reads share it */
async function sharedHandles() {
  const root = await navigator.storage.getDirectory();
  const name = `reader-probe-${crypto.randomUUID()}`;
  const handles = [];
  try {
    const file = /** @type {any} */ (await root.getFileHandle(name, { create: true }));
    handles.push(await file.createSyncAccessHandle({ mode: 'read-only' }));
    handles.push(await file.createSyncAccessHandle({ mode: 'read-only' }));
    return true;
  } catch {
    return false;
  } finally {
    handles.forEach(handle => handle.close());
    await root.removeEntry(name).catch(() => {});
  }
}

/**
 * How this browser's workers read files, in the order rings.js's readMethod gives
 * @returns {Promise<ReadMethod>}
 */
export const chooseMethod = async () =>
  readMethod({ sharedHandles: await sharedHandles(), fileReaderSync: Boolean(SyncReader) });

/**
 * An audio's conformed copy, opened to be read
 * @param {{ uuid: string, id: string, channels: number }} file
 * @param {ReadMethod} method
 * @returns {Promise<OpenFile>}
 */
export async function openConformed({ uuid, id, channels }, method) {
  const root = await navigator.storage.getDirectory();
  const folder = await (
    await (await root.getDirectoryHandle(FOLDER)).getDirectoryHandle(uuid)
  ).getDirectoryHandle(id);
  const handle = /** @type {any} */ (await folder.getFileHandle(CONFORMED));
  return method === 'sync'
    ? { channels, method, handle: await handle.createSyncAccessHandle({ mode: 'read-only' }) }
    : { channels, method, file: await handle.getFile() };
}

/** @param {OpenFile} open */
export const closeConformed = open => open.handle?.close();

/**
 * Frames of a file, interleaved: fewer than asked past its end. At once, except by slices.
 * @param {OpenFile} open
 * @param {number} frame
 * @param {number} count
 * @returns {Float32Array | Promise<Float32Array>}
 */
export function readFrames(open, frame, count) {
  const at = frame * open.channels * 4;
  const bytes = count * open.channels * 4;
  if (open.handle) {
    const samples = new Float32Array(count * open.channels);
    const got = open.handle.read(samples, { at });
    return got === bytes ? samples : samples.subarray(0, Math.floor(got / 4));
  }
  const slice = /** @type {File} */ (open.file).slice(at, at + bytes);
  if (open.method === 'reader') {
    const buffer = new SyncReader().readAsArrayBuffer(slice);
    return new Float32Array(buffer, 0, Math.floor(buffer.byteLength / 4));
  }
  return slice
    .arrayBuffer()
    .then(buffer => new Float32Array(buffer, 0, Math.floor(buffer.byteLength / 4)));
}
