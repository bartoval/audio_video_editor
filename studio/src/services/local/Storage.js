/**
 * Storage - keeps this device's data from being evicted and reports its size
 *
 * Projects and media live only in this browser, so the origin asks for
 * persistent storage: without it the browser may clear everything when the
 * disk runs low.
 */

import IndexedDB, { STORES } from './IndexedDB';
import { recordBytes } from './LocalMedia';

const storage = () => globalThis.navigator?.storage;

/**
 * Ask once for persistent storage. Chrome decides on its own (no prompt),
 * Firefox asks the user.
 * @returns {Promise<boolean>} whether the data is persisted
 */
export async function persist() {
  const api = storage();
  if (!api?.persist) return false;

  try {
    return (await api.persisted?.()) || (await api.persist());
  } catch {
    return false;
  }
}

/**
 * @returns {Promise<{usage: number, quota: number, persisted: boolean} | null>}
 *   null when the browser cannot tell
 */
export async function estimate() {
  const api = storage();
  if (!api?.estimate) return null;

  try {
    const [{ usage = 0, quota = 0 }, persisted] = await Promise.all([
      api.estimate(),
      api.persisted?.() ?? false
    ]);
    return { usage, quota, persisted: Boolean(persisted) };
  } catch {
    return null;
  }
}

/**
 * @typedef {{ audio: number, video: number, renders: number, waveforms: number, thumbnails: number, exports: number }} StorageBreakdown
 *   bytes of each kind of data this app keeps
 */

/** @param {unknown} value - bytes of the blobs and binary arrays inside a stored record */
const bytesOf = value => {
  if (!value || typeof value !== 'object') return 0;
  if (value instanceof Blob) return value.size;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;

  return Object.values(value).reduce((sum, item) => sum + bytesOf(item), 0);
};

/** Bytes of the export kept in OPFS while its preview is open */
const exportBytes = async () => {
  try {
    const folder = await storage()
      ?.getDirectory?.()
      .then(root => root.getDirectoryHandle('exports'));
    let total = 0;
    for await (const handle of folder?.values() ?? []) {
      if (handle.kind === 'file') total += (await handle.getFile()).size;
    }
    return total;
  } catch {
    return 0;
  }
};

/**
 * What takes the space: library audio, videos, renders (stretched or pitched audio), waveform
 * peaks, video thumbnails and the open export
 * @returns {Promise<StorageBreakdown>}
 */
export async function breakdown() {
  const db = IndexedDB.getInstance();
  const [media, peaks, thumbnails, exports] = await Promise.all([
    db.getAll(STORES.LOCAL_MEDIA),
    db.getAll(STORES.WAVEFORM_PEAKS),
    db.getAll(STORES.VIDEO_THUMBS),
    exportBytes()
  ]);
  const sizes = {
    audio: 0,
    video: 0,
    renders: 0,
    waveforms: bytesOf(peaks),
    thumbnails: bytesOf(thumbnails),
    exports
  };

  for (const record of media) {
    const size = recordBytes(record);
    if (record.kind === 'derived') sizes.renders += size;
    else if (record.kind === 'video') sizes.video += size;
    else sizes.audio += size;
  }

  return sizes;
}

/** Drop the stored waveform peaks: they are computed again when their audio loads */
export const clearWaveforms = () => IndexedDB.getInstance().clear(STORES.WAVEFORM_PEAKS);

/** Drop the stored video thumbnails: they are decoded again when their video opens */
export const clearThumbnails = () => IndexedDB.getInstance().clear(STORES.VIDEO_THUMBS);
