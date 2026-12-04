/**
 * Part B.2 and B.3: the WASM mixer on the audio thread. The module's bytes and its shared memory
 * come in processorOptions; it is compiled synchronously here, the plan made here, and the rings'
 * addresses sent back so the page (or a producer worker) can fill them. It mixes once told to
 * start, and reports how long its blocks took, every second.
 */
import { createMixer } from '../../../src/lib/audio/mixer/module.js';
import { planRings, profileClips } from './plan.js';

// The audio thread's clock: performance.now() where the worklet scope has it
const now = globalThis.performance?.now ? () => performance.now() : () => Date.now();

class WasmMixer extends AudioWorkletProcessor {
  constructor({ processorOptions: { bytes, memory, options, ringFrames } }) {
    super();
    const begun = now();
    this.mixer = createMixer(new WebAssembly.Module(bytes), memory);
    this.rings = planRings(this.mixer, profileClips(options), { eq: options.eq, ringFrames });
    this.started = false;
    this.busy = 0;
    this.worst = 0;
    this.blocks = 0;
    this.port.onmessage = ({ data }) => {
      if (data.start != null) {
        this.mixer.seek(data.start);
        this.started = true;
      }
    };
    this.port.postMessage({
      rings: this.rings,
      playheadIndex: this.mixer.playheadIndex(),
      setupMs: now() - begun,
      clock: globalThis.performance?.now ? 'performance.now' : 'Date.now'
    });
  }

  process(_inputs, outputs) {
    if (!this.started) return true;
    const begun = now();
    const [left, right] = this.mixer.process();
    const output = outputs[0];
    output[0].set(left);
    output[1]?.set(right);
    const spent = now() - begun;
    this.busy += spent;
    if (spent > this.worst) this.worst = spent;
    this.blocks++;

    if (this.blocks % 375 === 0) {
      this.port.postMessage({
        blocks: this.blocks,
        busyMs: this.busy,
        worstMs: this.worst,
        underruns: this.mixer.underruns(),
        playing: this.mixer.playingVoices()
      });
      this.busy = 0;
      this.worst = 0;
    }
    return true;
  }
}

registerProcessor('wasm-mixer', WasmMixer);
