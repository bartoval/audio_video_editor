// @ts-check

/**
 * Worker of scene detection: turns the decoded frames it receives into RGB at the analysis
 * size, so several frames are converted at once while the page decodes the next ones.
 */
import { createFrameReader } from './frameRGB';

const reader = createFrameReader();

/** @param {MessageEvent<{ id: number, frame: VideoFrame }>} event */
self.onmessage = async ({ data: { id, frame } }) => {
  try {
    // The reader reuses its output: the copy is what travels back
    const rgb = (await reader.read(frame)).slice();
    self.postMessage({ id, rgb }, { transfer: [rgb.buffer] });
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  } finally {
    frame.close();
  }
};
