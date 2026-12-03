import { isParallelStretchEnabled } from './wasm';
import { AudioError } from './errors/AudioError';
import { extractChannels, createFromChannels } from './utils/BufferUtils';
import { ASSETS } from '../../config/routes';
import ParallelStretchWorker from './ParallelStretchWorker';

const WORKER_TIMEOUT = 10000;

/**
 * Runs jobs one after the other. Worker replies carry no request id: two jobs in flight on
 * the same worker would both take the first reply (a second clip got the first clip's audio
 * and its own result was lost), so each worker gets one job at a time.
 * @returns {<T>(job: () => Promise<T>) => Promise<T>}
 */
export const createJobQueue = () => {
  let tail = Promise.resolve();

  return job => {
    const run = tail.then(job, job);
    tail = run.catch(() => {});

    return run;
  };
};

export default (() => {
  const stretchJobs = createJobQueue();

  let stretchWorker = null;
  let stretchPromise = null;

  /** Initialize worker with ready signal */
  const initWorker = path =>
    new Promise((resolve, reject) => {
      const worker = new Worker(path);
      const timeout = setTimeout(() => {
        worker.terminate();
        reject(AudioError.workerTimeout(path));
      }, WORKER_TIMEOUT);

      worker.onmessage = ({ data: { type, error } }) => {
        if (type === 'ready') {
          clearTimeout(timeout);
          resolve(worker);
        } else if (type === 'error') {
          clearTimeout(timeout);
          reject(new Error(error));
        }
      };

      worker.onerror = event => {
        clearTimeout(timeout);
        reject(event);
      };
    });

  /** Load stretch worker (rubberband WASM) */
  const loadStretch = () => {
    if (stretchWorker) {
      return Promise.resolve(stretchWorker);
    }

    if (!stretchPromise) {
      stretchPromise = initWorker(ASSETS.stretchWorker)
        .then(worker => {
          stretchWorker = worker;
          return worker;
        })
        .catch(error => {
          stretchPromise = null;
          console.error('[AudioWorker] Stretch worker failed:', error);
          throw error;
        });
    }

    return stretchPromise;
  };

  /** Handle worker message and resolve with AudioBuffer */
  const handleWorkerMessage = (worker, { sampleRate }, resolve, reject, onProgress) => {
    const handler = ({ data: { type, error, percent, channelBuffers, actualLength } }) => {
      if (type === 'progress' && onProgress) {
        onProgress(percent);

        return;
      }

      if (type === 'complete') {
        worker.removeEventListener('message', handler);
        onProgress?.(100);
        resolve(createFromChannels(channelBuffers, actualLength, sampleRate));

        return;
      }

      if (type === 'error') {
        worker.removeEventListener('message', handler);
        reject(new Error(error));
      }
    };

    worker.addEventListener('message', handler);
  };

  /** Send message to worker with transferable buffers */
  const postToWorker = (worker, type, data, channelBuffers) => {
    worker.postMessage(
      { type, data: { ...data, channelBuffers } },
      channelBuffers.map(buf => buf.buffer)
    );
  };

  /** Time-stretch and pitch-shift (single worker) */
  const stretchSingle = async (audioBuffer, stretchFactor, pitchValue = 0, onProgress = null) => {
    await loadStretch();

    const { sampleRate } = audioBuffer;
    const channelBuffers = extractChannels(audioBuffer);

    return new Promise((resolve, reject) => {
      handleWorkerMessage(stretchWorker, audioBuffer, resolve, reject, onProgress);
      postToWorker(
        stretchWorker,
        'stretch',
        { sampleRate, stretchFactor, pitchValue },
        channelBuffers
      );
    });
  };

  /** Time-stretch and pitch-shift (auto-select single or parallel), one request at a time */
  const stretch = (audioBuffer, stretchFactor, pitchValue = 0, onProgress = null) =>
    stretchJobs(() => stretchNow(audioBuffer, stretchFactor, pitchValue, onProgress));

  const stretchNow = async (audioBuffer, stretchFactor, pitchValue = 0, onProgress = null) => {
    // Try parallel if enabled
    if (isParallelStretchEnabled()) {
      try {
        const result = await ParallelStretchWorker.stretchParallel(
          audioBuffer,
          stretchFactor,
          pitchValue,
          onProgress
        );

        // Null: the audio is too short to split, the single worker takes it
        if (result !== null) {
          return result;
        }
      } catch (error) {
        console.warn('[AudioWorker] Parallel stretch failed, falling back to single:', error);
      }
    }

    // Fallback to single worker
    return stretchSingle(audioBuffer, stretchFactor, pitchValue, onProgress);
  };

  /** Terminate all workers */
  const terminate = () => {
    if (stretchWorker) {
      stretchWorker.terminate();
      stretchWorker = null;
      stretchPromise = null;
    }
  };

  return {
    stretch,
    terminate,
    isStretchReady: () => !!stretchWorker
  };
})();
