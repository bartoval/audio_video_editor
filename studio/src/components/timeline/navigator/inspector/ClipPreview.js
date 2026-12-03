// @ts-check

import { createEqChain } from '../../../../lib/audio/eq';
import { signal } from '../../../../lib/signal';

/**
 * Plays a clip's own decoded audio (crop, stretch and pitch included), so the
 * Inspector previews what the timeline plays: through the clip's EQ, at its volume and pan
 * (its fades are not played). Times are seconds from the clip start. It has its own
 * AudioContext: the timeline suspends the shared one.
 */
export default class ClipPreview {
  /** Whether it plays now */
  playing = signal(false);
  /** @type {AudioContext | null} */
  #context = null;
  /** @type {{ gain: GainNode, pan: StereoPannerNode } | null} */
  #mixNodes = null;
  #mix = { gain: 1, pan: 0 };
  /** @type {AudioBufferSourceNode | null} */
  #node = null;
  /** @type {import('../../../../project/eq').Eq | null} */
  #eq = null;
  /** @type {import('../../../../lib/audio/eq').EqChain | null} */
  #eqChain = null;
  /** @type {import('../../../../project/eq').EqBand | null} */
  #soloBand = null;
  /** @type {{ buffer: { get(): Promise<AudioBuffer> } | null } | null} */
  #audio = null;
  #offset = 0;
  #startedAt = 0;
  #frame = 0;
  /** Id of the latest play request: a slow decode never starts a stale one */
  #request = 0;
  #onTime;
  #onEnd;

  /**
   * @param {{ onTime?: (time: number) => void, onEnd?: () => void }} [callbacks]
   */
  constructor({ onTime, onEnd } = {}) {
    this.#onTime = onTime;
    this.#onEnd = onEnd;
  }

  /** @param {{ buffer: { get(): Promise<AudioBuffer> } | null } | null} audio */
  setAudio(audio) {
    this.stop();
    this.#audio = audio;
  }

  /**
   * The EQ to hear the clip through: at once if it plays
   * @param {import('../../../../project/eq').Eq | null} eq
   */
  setEq(eq) {
    this.#eq = eq;
    this.#eqChain?.set(eq, { smooth: true });
  }

  /**
   * The clip's volume (0-1) and pan (-1 to 1): at once if it plays
   * @param {{ gain: number, pan: number }} mix
   */
  setMix(mix) {
    this.#mix = mix;
    if (!this.#mixNodes || !this.#context) return;
    this.#mixNodes.gain.gain.setTargetAtTime(mix.gain, this.#context.currentTime, 0.01);
    this.#mixNodes.pan.pan.setTargetAtTime(mix.pan, this.#context.currentTime, 0.01);
  }

  /**
   * Hear only the frequencies around a band of the EQ, or everything again (null)
   * @param {import('../../../../project/eq').EqBand | null} band
   */
  listen(band) {
    this.#soloBand = band;
    this.#eqChain?.listen(band);
  }

  /**
   * The level of what plays at each frequency, after the EQ; null when it does not play
   * @param {number[]} frequencies - Hz
   * @returns {number[] | null} dB
   */
  spectrum(frequencies) {
    return this.#node && this.#eqChain ? this.#eqChain.spectrum(frequencies) : null;
  }

  isPlaying() {
    return this.#node !== null;
  }

  currentTime() {
    return this.#node && this.#context ? this.#context.currentTime - this.#startedAt : this.#offset;
  }

  /** @returns {Promise<boolean>} whether it started */
  async play() {
    const audio = this.#audio;

    if (!audio?.buffer || this.#node) {
      return false;
    }

    const request = ++this.#request;
    const buffer = await audio.buffer.get();
    this.#context ??= new AudioContext();

    // source → EQ → volume → pan → output
    if (!this.#eqChain || !this.#mixNodes) {
      this.#eqChain = createEqChain(this.#context);
      this.#mixNodes = {
        gain: this.#context.createGain(),
        pan: this.#context.createStereoPanner()
      };
      this.#eqChain.output.connect(this.#mixNodes.gain);
      this.#mixNodes.gain.connect(this.#mixNodes.pan);
      this.#mixNodes.pan.connect(this.#context.destination);
    }
    this.#mixNodes.gain.gain.value = this.#mix.gain;
    this.#mixNodes.pan.pan.value = this.#mix.pan;
    this.#eqChain.set(this.#eq);
    this.#eqChain.listen(this.#soloBand);

    if (this.#context.state === 'suspended') {
      await this.#context.resume();
    }

    if (request !== this.#request || audio !== this.#audio) {
      return false;
    }

    if (this.#offset >= buffer.duration) {
      this.#offset = 0;
    }

    const node = this.#context.createBufferSource();
    node.buffer = buffer;
    node.connect(this.#eqChain.input);
    node.onended = () => {
      this.#release();
      this.#offset = 0;
      this.#onTime?.(0);
      this.#onEnd?.();
    };
    node.start(0, this.#offset);

    this.#node = node;
    this.playing.set(true);
    this.#startedAt = this.#context.currentTime - this.#offset;
    this.#tick();

    return true;
  }

  pause() {
    this.#request++;
    this.#offset = this.currentTime();
    this.#release();
  }

  stop() {
    this.#request++;
    this.#release();
    this.#offset = 0;
  }

  /** @param {number} time */
  seek(time) {
    const wasPlaying = this.isPlaying();

    this.pause();
    this.#offset = Math.max(0, time);
    this.#onTime?.(this.#offset);

    if (wasPlaying) {
      this.play();
    }
  }

  destroy() {
    this.stop();
    this.#eqChain?.disconnect();
    this.#eqChain = null;
    this.#mixNodes?.gain.disconnect();
    this.#mixNodes?.pan.disconnect();
    this.#mixNodes = null;
    this.#context?.close();
    this.#context = null;
    this.#audio = null;
  }

  #tick = () => {
    if (this.#node) {
      this.#onTime?.(this.currentTime());
      this.#frame = requestAnimationFrame(this.#tick);
    }
  };

  #release() {
    cancelAnimationFrame(this.#frame);

    const node = this.#node;
    this.#node = null;
    this.playing.set(false);

    if (node) {
      node.onended = null;
      node.stop();
      node.disconnect();
    }
  }
}
