/**
 * Part B.2 and B.3: the WASM mixer on the audio thread. The module's bytes and its shared memory
 * come in processorOptions; it is compiled synchronously here, the plan made here, and the rings'
 * addresses sent back so the page (or a producer worker) can fill them. It mixes once told to
 * start, and reports how long its blocks took, every second.
 */
import {
  Heap,
  MixerLink,
  RECORD,
  createInstance,
  record
} from '../../../src/lib/audio/mixer/module.js';
import { RATE, planRings, profileClips } from './plan.js';

// The audio thread's clock: performance.now() where the worklet scope has it
const now = globalThis.performance?.now ? () => performance.now() : () => Date.now();

class WasmMixer extends AudioWorkletProcessor {
  constructor({ processorOptions: { bytes, memory, options, ringFrames } }) {
    super();
    const begun = now();
    this.instance = createInstance(new WebAssembly.Module(bytes), memory);
    this.instance.init(RATE);
    this.heap = new Heap(memory, this.instance.layout.heap);
    this.link = new MixerLink(memory, this.instance.layout);
    this.rings = planRings(this.instance, this.heap, profileClips(options), {
      eq: options.eq,
      ringFrames
    });
    this.started = false;
    this.busy = 0;
    this.worst = 0;
    this.blocks = 0;
    this.port.onmessage = ({ data }) => {
      if (data.start != null) {
        this.instance.apply(this.heap, [record(RECORD.PLAY, -1, [0], data.start)]);
        this.started = true;
      }
    };
    this.port.postMessage({
      rings: this.rings,
      statusAddress: this.instance.layout.status,
      setupMs: now() - begun,
      clock: globalThis.performance?.now ? 'performance.now' : 'Date.now'
    });
  }

  process(_inputs, outputs) {
    if (!this.started) return true;
    const begun = now();
    const [left, right] = this.instance.process(currentFrame);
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
        underruns: this.link.status().underruns,
        playing: this.link.status().sounding
      });
      this.busy = 0;
      this.worst = 0;
    }
    return true;
  }
}

registerProcessor('wasm-mixer', WasmMixer);
