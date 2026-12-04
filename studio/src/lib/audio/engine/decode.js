// @ts-check

import { PROJECT_RATE } from './context';
import { AudioError } from '../errors/AudioError';

/**
 * Decode an audio file. The browser resamples it to `sampleRate`, the project's by default, so
 * every source plays at the rate of playback and the export.
 * @param {Blob | ArrayBuffer} file
 * @param {{ sampleRate?: number }} [options]
 * @returns {Promise<AudioBuffer>}
 */
export async function decode(file, { sampleRate = PROJECT_RATE } = {}) {
  const bytes = file instanceof Blob ? await file.arrayBuffer() : file;
  const context = new OfflineAudioContext(1, 1, sampleRate);

  try {
    return await context.decodeAudioData(bytes);
  } catch (error) {
    throw AudioError.decode(error);
  }
}
