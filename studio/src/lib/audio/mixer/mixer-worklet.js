/**
 * The mixer on the audio thread (ADR 016): the module's bytes and its shared memory come in
 * processorOptions; it is compiled here, synchronously, and this instance is the only one that
 * runs code on that memory. Each block it reads its command queue and writes the output, the
 * status and the taps. A module built for another ABI is refused.
 */
import { StaleModuleError, createInstance } from './module.js';

class StudioMixer extends AudioWorkletProcessor {
  /** @type {import('./module.js').MixerInstance | null} */
  instance = null;

  /** @param {{ processorOptions: { bytes: ArrayBuffer, memory: WebAssembly.Memory, sampleRate: number } }} options */
  constructor({ processorOptions: { bytes, memory, sampleRate } }) {
    super();
    try {
      this.instance = createInstance(new WebAssembly.Module(bytes), memory);
      this.instance.init(sampleRate);
      this.port.postMessage({ layout: this.instance.layout });
    } catch (error) {
      this.port.postMessage({
        error: error instanceof Error ? error.message : String(error),
        stale: error instanceof StaleModuleError
      });
    }
  }

  /**
   * @param {Float32Array[][]} _inputs
   * @param {Float32Array[][]} outputs
   */
  process(_inputs, outputs) {
    if (!this.instance) return true;
    const [left, right] = this.instance.process(currentFrame);
    outputs[0][0].set(left);
    outputs[0][1]?.set(right);
    return true;
  }
}

registerProcessor('studio-mixer', StudioMixer);
