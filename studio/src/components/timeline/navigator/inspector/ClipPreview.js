// @ts-check

import { signal } from '../../../../lib/signal';
import audioEngine from '../../../../services/audioEngine';

/**
 * Plays the selected clip alone, as it is heard (the Inspector's draft included; not its
 * fades), through the engine's audition. Times are seconds from the clip start.
 */
export default class ClipPreview {
  /** Whether it plays now */
  playing = signal(false);
  /** @type {string | null} */
  #clipId = null;
  /** @type {{ currentTime: () => number, stop: () => void } | null} */
  #handle = null;
  #offset = 0;
  #frame = 0;
  /** Id of the latest play request: a slow load never starts a stale one */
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

  /** @param {string | null} clipId */
  setClip(clipId) {
    this.stop();
    this.#clipId = clipId;
  }

  isPlaying() {
    return this.#handle !== null;
  }

  currentTime() {
    return this.#handle ? this.#handle.currentTime() : this.#offset;
  }

  /** @returns {Promise<boolean>} whether it started */
  async play() {
    const clipId = this.#clipId;

    if (!clipId || this.#handle) {
      return false;
    }

    const request = ++this.#request;
    const handle = await audioEngine.audition(clipId, {
      from: this.#offset,
      onEnded: () => {
        this.#release();
        this.#offset = 0;
        this.#onTime?.(0);
        this.#onEnd?.();
      }
    });

    if (!handle) {
      return false;
    }

    if (request !== this.#request || clipId !== this.#clipId) {
      handle.stop();
      return false;
    }

    this.#offset = handle.from;
    this.#handle = handle;
    this.playing.set(true);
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
    this.#clipId = null;
  }

  #tick = () => {
    if (this.#handle) {
      this.#onTime?.(this.currentTime());
      this.#frame = requestAnimationFrame(this.#tick);
    }
  };

  #release() {
    cancelAnimationFrame(this.#frame);

    const handle = this.#handle;
    this.#handle = null;
    this.playing.set(false);
    handle?.stop();
  }
}
