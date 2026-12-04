/**
 * The WASM mixer from JavaScript: its memory (shared, so a worker can fill its ring buffers),
 * its instance, and its plan made from clips. Works in Node, a Worker and an AudioWorklet
 * (synchronous instantiation from bytes).
 */

export const BLOCK = 128;
const PAGE = 65536;
/** The module asks for 8 MB to start with (its plan and its stack); it grows from there */
const INITIAL_PAGES = 128;
const MAX_PAGES = 65536;

const CURVES = { linear: 0, log: 1, s: 2 };
const BAND_TYPES = { highpass: 0, lowshelf: 1, peaking: 2, notch: 3, highshelf: 4, lowpass: 5 };

/** Memory for one mixer, shared */
export const createMemory = () =>
  new WebAssembly.Memory({ initial: INITIAL_PAGES, maximum: MAX_PAGES, shared: true });

/**
 * @param {BufferSource | WebAssembly.Module} bytes - the module, or its bytes
 * @param {WebAssembly.Memory} [memory]
 */
export function createMixer(bytes, memory = createMemory()) {
  const module = bytes instanceof WebAssembly.Module ? bytes : new WebAssembly.Module(bytes);
  const { exports } = new WebAssembly.Instance(module, { env: { memory } });
  const at = pointer => pointer >>> 0;
  const floats = (pointer, length) => new Float32Array(memory.buffer, at(pointer), length);

  return {
    exports,
    memory,

    /** @param {number} sampleRate @param {number} edgeFade - seconds, 0: none */
    init(sampleRate, edgeFade) {
      exports.mx_init(sampleRate, edgeFade);
    },

    reset() {
      exports.mx_reset();
    },

    /** Floats set aside in the module's memory: [address, view] */
    reserveFloats(count) {
      const pointer = at(exports.mx_reserve(count * 4));
      if (!pointer) throw new Error(`The mixer could not set aside ${count * 4} bytes`);
      return [pointer, floats(pointer, count)];
    },

    /**
     * A voice: a clip of an interleaved source in the module's memory
     * @param {object} voice
     * @param {number} voice.order - its place in the sum (clips sorted by id)
     * @param {number} voice.data - address of the source
     * @param {number} voice.channels
     * @param {number} [voice.fileFrames] - memory source: its frames
     * @param {number} [voice.ringFrames] - ring source: its size, a power of two
     * @param {object} voice.clip - start, source {start, end}, gain, pan, fadeIn, fadeOut,
     *   fadeInCurve, fadeOutCurve, as the project has them
     */
    addVoice({ order, data, channels, fileFrames = 0, ringFrames = 0, clip }) {
      const index = exports.mx_add_voice(
        order,
        data,
        channels,
        fileFrames,
        ringFrames,
        clip.start,
        clip.source.start,
        clip.source.end,
        clip.gain,
        clip.pan,
        clip.fadeIn ?? 0,
        CURVES[clip.fadeInCurve ?? 'log'],
        clip.fadeOut ?? 0,
        CURVES[clip.fadeOutCurve ?? 'log']
      );
      if (index < 0) throw new Error('Too many voices');
      if (clip.eq?.on && clip.eq.bands.length) this.setEq(index, clip.eq.bands);
      return index;
    },

    /** The bands of a voice's EQ, as project/eq.js has them */
    setEq(voice, bands) {
      const [pointer] = this.reserveFloats(bands.length * 12);
      const values = new Float64Array(memory.buffer, pointer, bands.length * 6);
      bands.forEach((band, index) =>
        values.set(
          [
            BAND_TYPES[band.type],
            band.frequency,
            band.gain,
            band.q,
            band.slope ?? 12,
            band.on ? 1 : 0
          ],
          index * 6
        )
      );
      exports.mx_set_eq(voice, pointer, bands.length);
    },

    /** The frames written to a ring voice so far, an Int32Array index of the shared memory */
    ringCountIndex(voice) {
      return at(exports.mx_ring_count(voice)) / 4;
    },

    /** The timeline frame of the next block, published by the mixer (Int32Array index) */
    playheadIndex() {
      return at(exports.mx_playhead()) / 4;
    },

    commit() {
      exports.mx_commit();
    },

    seek(frame) {
      exports.mx_seek(frame);
    },

    /** One block: [left, right], views into the module's memory, valid until the next block */
    process() {
      const pointer = at(exports.mx_process());
      return [floats(pointer, BLOCK), floats(pointer + BLOCK * 4, BLOCK)];
    },

    underruns: () => exports.mx_underruns() >>> 0,
    playingVoices: () => exports.mx_playing_voices()
  };
}

/**
 * Plays a project's clips (no stretch or pitch) from AudioBuffer-like sources: each source copied
 * once into the module's memory, interleaved; the voices summed in the order of the clip ids
 * @param {ReturnType<typeof createMixer>} mixer
 * @param {{ clips: Record<string, object>, edgeFades?: boolean }} project
 * @param {Record<string, { sampleRate: number, length: number, numberOfChannels: number, getChannelData: (c: number) => Float32Array }>} library
 * @param {{ sampleRate: number, edgeFade: number }} options
 */
export function planProject(mixer, project, library, { sampleRate, edgeFade }) {
  mixer.reset();
  mixer.init(sampleRate, project.edgeFades === false ? 0 : edgeFade);

  const copied = new Map();
  const copy = audioId => {
    if (!copied.has(audioId)) {
      const file = library[audioId];
      const channels = file.numberOfChannels;
      const [pointer, view] = mixer.reserveFloats(file.length * channels);
      for (let c = 0; c < channels; c++) {
        const samples = file.getChannelData(c);
        for (let i = 0; i < file.length; i++) view[i * channels + c] = samples[i];
      }
      copied.set(audioId, { pointer, channels, frames: file.length });
    }
    return copied.get(audioId);
  };

  const ids = Object.keys(project.clips).sort();
  ids.forEach((id, order) => {
    const clip = project.clips[id];
    if (clip.muted) return;
    const source = copy(clip.audioId);
    mixer.addVoice({
      order,
      data: source.pointer,
      channels: source.channels,
      fileFrames: source.frames,
      clip
    });
  });
  mixer.commit();
}

/** The mix from `fromFrame` for `frames`, block by block: [left, right] */
export function render(mixer, fromFrame, frames) {
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  mixer.seek(fromFrame);
  for (let at = 0; at < frames; at += BLOCK) {
    const [l, r] = mixer.process();
    const count = Math.min(BLOCK, frames - at);
    left.set(l.subarray(0, count), at);
    right.set(r.subarray(0, count), at);
  }
  return [left, right];
}

export { PAGE };
