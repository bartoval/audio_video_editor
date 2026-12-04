// @ts-check

import { DEFAULT_MIN_SCENE_LENGTH, DEFAULT_THRESHOLD, SceneDetector } from './scenes';
import { createFramePool } from './framePool';

/**
 * @typedef {{ time: number, type: 'cut' }} Scene
 */

/**
 * Find the cuts of a video on this device: every frame is decoded (WebCodecs, through
 * mediabunny), shrunk as OpenCV's INTER_LINEAR does on worker threads, and compared with the
 * previous one, in order.
 * @param {Blob} video
 * @param {{ threshold?: number, minSceneLength?: number, onProgress?: (done: number) => void, signal?: AbortSignal }} [options]
 *   minSceneLength in seconds; onProgress gets 0..1; signal stops it with its abort reason
 * @returns {Promise<Scene[]>} times in seconds, rounded to the millisecond
 */
export async function detectScenes(
  video,
  {
    threshold = DEFAULT_THRESHOLD,
    minSceneLength = DEFAULT_MIN_SCENE_LENGTH,
    onProgress,
    signal
  } = {}
) {
  signal?.throwIfAborted();
  const { ALL_FORMATS, BlobSource, Input, VideoSampleSink } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(video), formats: ALL_FORMATS });

  try {
    const track = await input.getPrimaryVideoTrack();

    if (!track || !(await track.canDecode())) {
      throw new Error('This browser cannot decode the video.');
    }

    const { averagePacketRate: fps } = await track.computePacketStats();
    const duration = await track.computeDuration();
    const pool = createFramePool();
    const detector = new SceneDetector({ threshold, minLength: Math.trunc(minSceneLength * fps) });
    /** @type {number[]} presentation time of each frame */
    const times = [];
    /** @type {Scene[]} */
    const scenes = [];
    /** @type {Promise<Uint8Array>[]} frames being converted, in decoding order */
    const converting = [];
    // Enough frames in flight to keep every worker busy, few enough not to starve the decoder
    const inFlight = pool.size * 2;

    const compareNext = async () => {
      const rgb = await /** @type {Promise<Uint8Array>} */ (converting.shift());
      const frame = times.length - converting.length - 1;

      if (detector.add(rgb)) {
        scenes.push({ time: Math.round(times[detector.cut] * 1000) / 1000, type: 'cut' });
      }

      if (duration > 0) onProgress?.(Math.min(1, times[frame] / duration));
    };

    try {
      for await (const sample of new VideoSampleSink(track).samples()) {
        if (signal?.aborted) {
          sample.close();
          signal.throwIfAborted();
        }
        times.push(sample.timestamp);
        // The frame as decoded, not rotated: rotation does not change the scores
        const frame = sample.toVideoFrame();
        sample.close();
        const rgb = pool.read(frame);
        // A failure surfaces when its turn to be compared comes
        rgb.catch(() => {});
        converting.push(rgb);

        if (converting.length >= inFlight) await compareNext();
      }

      while (converting.length) await compareNext();
    } finally {
      pool.destroy();
    }

    return scenes;
  } finally {
    input.dispose();
  }
}
