// @ts-check

import { createFrameReader } from './frameRGB';

/** Frames converted at once: more workers than this gain little, decoding becomes the limit */
const MAX_WORKERS = 3;

/**
 * @typedef {Object} FramePool
 * @property {(frame: VideoFrame) => Promise<Uint8Array>} read - RGB at the analysis size; the
 *   pool closes the frame
 * @property {number} size - frames it converts at once
 * @property {() => void} destroy
 */

/**
 * Converts decoded frames to RGB on worker threads, in parallel, or on this thread where
 * workers cannot take video frames
 * @returns {FramePool}
 */
export function createFramePool() {
  const count = Math.max(1, Math.min(MAX_WORKERS, (navigator.hardwareConcurrency || 2) - 1));

  if (typeof Worker === 'undefined') return localPool();

  /** @type {Map<number, { resolve: (rgb: Uint8Array) => void, reject: (error: Error) => void }>} */
  const waiting = new Map();
  const workers = Array.from({ length: count }, () => {
    const worker = new Worker(new URL('./frameWorker.js', import.meta.url), { type: 'module' });

    worker.onmessage = ({ data: { id, rgb, error } }) => {
      const pending = waiting.get(id);
      waiting.delete(id);
      if (error) pending?.reject(new Error(error));
      else pending?.resolve(rgb);
    };
    worker.onerror = event => {
      event.preventDefault();
      waiting.forEach(({ reject }) => reject(new Error(event.message || 'Frame worker failed')));
      waiting.clear();
    };

    return worker;
  });
  let next = 0;

  return {
    size: count,
    read(frame) {
      const id = next++;

      return new Promise((resolve, reject) => {
        waiting.set(id, { resolve, reject });
        workers[id % count].postMessage({ id, frame }, { transfer: [frame] });
      });
    },
    destroy() {
      workers.forEach(worker => worker.terminate());
      waiting.forEach(({ reject }) => reject(new Error('Frame pool closed')));
      waiting.clear();
    }
  };
}

/** @returns {FramePool} */
function localPool() {
  const reader = createFrameReader();

  return {
    size: 1,
    async read(frame) {
      try {
        return (await reader.read(frame)).slice();
      } finally {
        frame.close();
      }
    },
    destroy() {}
  };
}
