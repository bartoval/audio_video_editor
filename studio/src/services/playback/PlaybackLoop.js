// @ts-check

/**
 * PlaybackLoop - manages RAF update loop
 */
import { setFrames, MasterClock } from '../../lib';

class PlaybackLoop {
  /** @type {((time: number) => void) | null} */
  #onUpdate = null;
  /** @type {(() => void) | null} */
  #onEndReached = null;

  constructor() {
    this.tick = this.tick.bind(this);
  }

  /**
   * @param {(time: number) => void} callback
   */
  setOnUpdate(callback) {
    this.#onUpdate = callback;
  }

  /**
   * @param {() => void} callback
   */
  setOnEndReached(callback) {
    this.#onEndReached = callback;
  }

  start() {
    window.requestAnimationFrame(this.tick);
  }

  /**
   * @param {DOMHighResTimeStamp} preciseTimestamp
   */
  tick(preciseTimestamp) {
    window.requestAnimationFrame(this.tick);

    try {
      const timestamp = preciseTimestamp || performance.now() || Date.now();
      const wasPlaying = MasterClock.isPlaying();
      // The clock tells its subscribers (playbackStore) the new time
      const dt = MasterClock.tick(timestamp);

      if (wasPlaying) {
        this.#onUpdate?.(MasterClock.getTime());

        // The clock stops itself at the end; audio and video stop with it
        if (!MasterClock.isPlaying()) {
          this.#onEndReached?.();
        }
      }

      setFrames(dt);
    } catch (error) {
      console.error('[PlaybackLoop] RAF error:', error);
    }
  }
}

export default new PlaybackLoop();
