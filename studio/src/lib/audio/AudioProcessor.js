import { isWasmEnabled, isWorkerEnabled } from './wasm';
import WasmProcessor from './processors/WasmProcessor';
import { AUDIO } from '../../config/constants';

const { MAX_DURATION_WASM } = AUDIO;

/** Processing remains local; never silently fall back to a server request. */
const getProcessor = buffer => {
  if (!isWasmEnabled() || !isWorkerEnabled()) {
    throw new Error('Local audio processing requires WASM and Worker support.');
  }
  if (buffer?.duration > MAX_DURATION_WASM) {
    throw new Error(
      `Local audio processing supports clips up to ${MAX_DURATION_WASM / 60} minutes. Split the clip first.`
    );
  }
  return WasmProcessor;
};

/**
 * Time-stretch and pitch-shift audio
 * @param {AudioBuffer} sourceBuffer - the unstretched audio
 * @param {number} stretchFactor - output length / input length
 * @param {number} pitchValue - semitones
 * @returns {Promise<{ buffer: AudioBuffer, duration: number }>}
 */
const stretch = async (sourceBuffer, stretchFactor, pitchValue) => {
  const processor = getProcessor(sourceBuffer);

  return processor.stretch(sourceBuffer, stretchFactor, pitchValue);
};

export default { stretch };
