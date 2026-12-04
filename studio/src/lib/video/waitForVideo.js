// @ts-check

/**
 * Resolves on the video's next `event`; rejects on an error or after 5 s
 * @param {HTMLVideoElement} video
 * @param {string} event
 * @returns {Promise<void>}
 */
export function waitForVideo(video, event) {
  return new Promise((resolve, reject) => {
    const cleanup = () => {
      clearTimeout(timer);
      video.removeEventListener(event, ready);
      video.removeEventListener('error', failed);
    };
    const ready = () => {
      cleanup();
      resolve();
    };
    const failed = () => {
      cleanup();
      reject(new Error('Frame unavailable'));
    };
    const timer = setTimeout(failed, 5000);
    video.addEventListener(event, ready, { once: true });
    video.addEventListener('error', failed, { once: true });
  });
}
