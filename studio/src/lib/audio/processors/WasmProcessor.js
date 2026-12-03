import AudioWorker from '../AudioWorker';

/** No-op progress callback */
const noop = () => {};

/** Time-stretch and pitch-shift in the WASM worker(s) */
function createWasmProcessor() {
  /**
   * @param {AudioBuffer} sourceBuffer
   * @param {number} stretchFactor - output length / input length
   * @param {number} pitchValue - semitones
   * @returns {Promise<{ buffer: AudioBuffer, duration: number }>}
   */
  const stretch = async (sourceBuffer, stretchFactor, pitchValue) => {
    const buffer = await AudioWorker.stretch(sourceBuffer, stretchFactor, pitchValue, noop);

    return { buffer, duration: buffer.duration };
  };

  return { stretch };
}

export default createWasmProcessor();
