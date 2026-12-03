// @ts-check

import { waitForVideo } from './waitForVideo';

/**
 * @typedef {Object} ThumbSeeker
 * @property {number} width - of a thumbnail, px
 * @property {(times: number[]) => void} request - the thumbnails wanted now; replaces the last request
 * @property {() => void} destroy
 */

/**
 * Thumbnails read by seeking a <video>, for files WebCodecs cannot decode. One seek at a time;
 * a new request replaces what the last one still waited for.
 * @param {Blob} blob - the video file
 * @param {{ height: number, onThumb: (time: number, image: Blob) => void }} options
 * @returns {Promise<ThumbSeeker | null>} null when the browser cannot play the file
 */
export async function createThumbSeeker(blob, { height, onThumb }) {
  const video = document.createElement('video');
  const url = URL.createObjectURL(blob);
  const release = () => {
    video.removeAttribute('src');
    video.load();
    URL.revokeObjectURL(url);
  };
  video.muted = true;
  video.preload = 'auto';
  video.src = url;

  try {
    await waitForVideo(video, 'loadeddata');
  } catch {
    release(); // the video player reports unsupported media
    return null;
  }

  const width = Math.max(height, Math.round((height * video.videoWidth) / video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  /** @type {number[]} */
  let queue = [];
  let busy = false;
  let destroyed = false;

  const run = async () => {
    busy = true;
    try {
      while (queue.length && !destroyed) {
        const time = Math.min(video.duration - 0.001, /** @type {number} */ (queue.shift()));
        if (Math.abs(video.currentTime - time) > 0.001) {
          const seeked = waitForVideo(video, 'seeked');
          video.currentTime = time;
          await seeked;
        }
        if (destroyed) break;
        canvas.getContext('2d')?.drawImage(video, 0, 0, width, height);
        /** @type {Blob | null} */
        const image = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', 0.8));
        if (image && !destroyed) onThumb(time, image);
      }
    } catch {
      /* Cancelled or unsupported seeks leave the strip as it is. */
    } finally {
      busy = false;
    }
  };

  return {
    width,
    request(times) {
      queue = times;
      if (!busy) run();
    },
    destroy() {
      destroyed = true;
      queue = [];
      release();
    }
  };
}
