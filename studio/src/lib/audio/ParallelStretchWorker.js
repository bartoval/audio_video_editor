/**
 * ParallelStretchWorker - Manages parallel audio stretching using multiple workers
 *
 * Splits audio into chunks that overlap, processes them in parallel, then crossfades them back
 * where they overlap (stretchChunks.js): the result is the input stretched once, exactly its
 * length times the factor.
 */

import { ASSETS } from '../../config/routes';
import { getParallelWorkerCount } from './wasm';
import { extractChannels, createFromChannels } from './utils/BufferUtils';
import { joinChunks, planChunks } from './stretchChunks';

// Overlap duration in seconds for crossfade between chunks
const OVERLAP_SECONDS = 0.5;

// Minimum chunk duration in seconds (don't parallelize very short audio)
const MIN_CHUNK_SECONDS = 2;

const WORKER_TIMEOUT = 30000;

let workerPool = [];
let poolReady = false;
let poolPromise = null;

/** Initialize a single worker */
const initWorker = () =>
  new Promise((resolve, reject) => {
    const worker = new Worker(ASSETS.stretchWorker);

    const timeout = setTimeout(() => {
      worker.terminate();
      reject(new Error('[ParallelStretch] Worker timeout'));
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

/** Initialize worker pool */
const initPool = async () => {
  if (poolReady) {
    return workerPool;
  }

  if (poolPromise) {
    return poolPromise;
  }

  poolPromise = (async () => {
    const count = getParallelWorkerCount();

    const workers = await Promise.all(Array.from({ length: count }, () => initWorker()));

    workerPool = workers;
    poolReady = true;

    return workers;
  })();

  return poolPromise;
};

/** Terminate all workers in pool */
const terminatePool = () => {
  workerPool.forEach(w => w.terminate());
  workerPool = [];
  poolReady = false;
  poolPromise = null;
};

/** Process a single chunk with a worker */
const processChunk = (worker, chunkChannels, sampleRate, stretchFactor, pitchValue) =>
  new Promise((resolve, reject) => {
    const handler = ({ data: { type, error, channelBuffers, actualLength } }) => {
      if (type === 'complete') {
        worker.removeEventListener('message', handler);
        resolve({ channelBuffers, actualLength });

        return;
      }

      if (type === 'error') {
        worker.removeEventListener('message', handler);
        reject(new Error(error));
      }
      // Ignore progress messages for chunks
    };

    worker.addEventListener('message', handler);

    // Send chunk to worker
    worker.postMessage(
      {
        type: 'stretch',
        data: {
          channelBuffers: chunkChannels,
          sampleRate,
          stretchFactor,
          pitchValue
        }
      },
      chunkChannels.map(ch => ch.buffer)
    );
  });

/**
 * Stretch audio using parallel workers
 * @param {AudioBuffer} audioBuffer - Input audio
 * @param {number} stretchFactor - output length / input length (<1 = faster)
 * @param {number} pitchValue - Pitch shift in semitones
 * @param {Function} onProgress - Progress callback
 * @returns {Promise<AudioBuffer>} Stretched audio
 */
const stretchParallel = async (audioBuffer, stretchFactor, pitchValue = 0, onProgress = null) => {
  const { sampleRate, numberOfChannels, length } = audioBuffer;
  const duration = length / sampleRate;

  // For short audio, don't parallelize (overhead not worth it)
  const workerCount = getParallelWorkerCount();

  if (duration < MIN_CHUNK_SECONDS * workerCount) {
    return null; // Signal to use single worker
  }

  await initPool();

  const channels = extractChannels(audioBuffer);
  const plan = planChunks(length, workerPool.length, Math.floor(OVERLAP_SECONDS * sampleRate));
  const chunks = plan.map(({ start, end }, index) => ({
    index,
    channels: channels.map(channel => channel.slice(start, end))
  }));

  onProgress?.(10);

  // Process all chunks in parallel
  const processPromises = chunks.map((chunk, i) =>
    processChunk(workerPool[i], chunk.channels, sampleRate, stretchFactor, pitchValue).then(
      result => {
        onProgress?.(10 + ((i + 1) / chunks.length) * 80);

        return { ...result, index: chunk.index };
      }
    )
  );

  const processedChunks = await Promise.all(processPromises);

  // Sort by index (in case they complete out of order)
  processedChunks.sort((a, b) => a.index - b.index);

  onProgress?.(90);

  // Each piece where its input starts, crossfaded where two overlap
  const mergedChannels = Array.from({ length: numberOfChannels }, (_, channel) =>
    joinChunks(
      processedChunks.map(chunk => chunk.channelBuffers[channel]),
      plan,
      stretchFactor,
      length
    )
  );

  const result = createFromChannels(mergedChannels, mergedChannels[0].length, sampleRate);

  onProgress?.(100);

  return result;
};

/** Check if pool is ready */
const isReady = () => poolReady;

/** Get current pool size */
const getPoolSize = () => workerPool.length;

export default {
  stretchParallel,
  initPool,
  terminatePool,
  isReady,
  getPoolSize
};
