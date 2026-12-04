// @ts-check

import { TIMING } from '../config/constants';
import { PLAYBACK } from '../config/ui';

const { SYNC_THRESHOLD_MS } = PLAYBACK;
const { SYNC_CHECK_INTERVAL } = TIMING;
/** A heard time this much earlier than the last is a jump back (a loop's wrap), not jitter, s */
const LOOP_BACK = 0.05;

/**
 * MasterClock - the one owner of playback time, playing state and length (ADR 008).
 * While it plays, its time is the time being heard, when it follows one (ADR 015: the audio clock
 * as master): it holds until the first sound is heard, and the video starts with it. It keeps the
 * video element in step; subscribers (playbackStore) hear every change, ticks included.
 */
class MasterClock {
  /** @type {number} */
  #syncThresholdMs;
  /** @type {number} */
  #syncCheckInterval;
  /** @type {number} */
  #time = 0;
  /** @type {number} */
  #duration = 0;
  /** @type {boolean} */
  #isPlaying = false;
  /** @type {number} */
  #lastTimestamp = -1;
  /** @type {HTMLVideoElement | null} */
  #videoElement = null;
  /** The timeline time being heard, null before the first sound of a play: the audio engine's */
  /** @type {(() => number | null) | null} */
  #heardTime = null;
  /** @type {Set<(time: number, isPlaying: boolean, duration: number) => void>} */
  #subscribers = new Set();
  /** @type {ReturnType<typeof setInterval> | null} */
  #syncCheckTimer = null;

  /**
   * @param {{ syncThresholdMs?: number, syncCheckInterval?: number }} [options]
   */
  constructor({
    syncThresholdMs = SYNC_THRESHOLD_MS,
    syncCheckInterval = SYNC_CHECK_INTERVAL
  } = {}) {
    this.#syncThresholdMs = syncThresholdMs;
    this.#syncCheckInterval = syncCheckInterval;
  }

  /**
   * Initialize clock with duration (resets state)
   * @param {number} duration - Duration in seconds
   */
  init(duration) {
    if (isNaN(duration) || duration < 0) {
      throw new Error('[MasterClock] Invalid duration: ' + duration);
    }

    this.#duration = duration;
    this.#time = 0;
    this.#isPlaying = false;
    this.#lastTimestamp = -1;
    this.#stopSyncMonitor();
    this.#notifySubscribers();
  }

  /**
   * Update duration without resetting playback state
   * @param {number} newDuration - New duration in seconds
   */
  setDuration(newDuration) {
    if (isNaN(newDuration) || newDuration < 0) {
      throw new Error('[MasterClock] Invalid duration: ' + newDuration);
    }

    this.#duration = newDuration;
    this.#time = Math.min(this.#time, this.#duration);
    this.#notifySubscribers();
  }

  /**
   * Register video element for sync
   * @param {HTMLVideoElement} videoEl
   */
  registerVideo(videoEl) {
    this.#videoElement = videoEl;
  }

  /**
   * Follow the time being heard: while playing, the clock is the sound's
   * @param {(() => number | null) | null} heardTime - timeline seconds at the speakers, null until
   *   a play's first sound is heard
   */
  followHeardTime(heardTime) {
    this.#heardTime = heardTime;
  }

  /**
   * Subscribe to every change of time, playing state or length
   * @param {(time: number, isPlaying: boolean, duration: number) => void} callback
   * @returns {() => void} Unsubscribe function
   */
  subscribe(callback) {
    this.#subscribers.add(callback);

    return () => this.#subscribers.delete(callback);
  }

  /** Get current time in seconds */
  getTime() {
    return this.#time;
  }

  /** Get total duration in seconds */
  getDuration() {
    return this.#duration;
  }

  /** Check if playing */
  isPlaying() {
    return this.#isPlaying;
  }

  /**
   * Seek to specific time
   * @param {number} time - Target time in seconds
   */
  seekTo(time) {
    if (isNaN(time) || time < 0) {
      throw new Error('[MasterClock] Invalid seek time: ' + time);
    }

    this.#time = Math.min(time, this.#duration);

    if (this.#videoElement) {
      this.#videoElement.currentTime = this.#time;
    }

    this.#notifySubscribers();
  }

  /** Start playback */
  play() {
    if (this.#isPlaying) {
      return;
    }

    this.#isPlaying = true;
    this.#lastTimestamp = -1;
    this.#startSyncMonitor();
    this.#notifySubscribers();
  }

  /** Pause playback */
  pause() {
    this.#isPlaying = false;
    this.#stopSyncMonitor();
    this.#notifySubscribers();
  }

  /** Stop and reset */
  stop() {
    this.#isPlaying = false;
    this.#time = 0;
    this.#lastTimestamp = -1;
    this.#stopSyncMonitor();
    this.#notifySubscribers();
  }

  /**
   * RAF tick - advance time
   * @param {number} [timestamp] - RAF timestamp
   * @returns {number} Delta time in seconds
   */
  tick(timestamp) {
    if (!this.#isPlaying) {
      return 0;
    }

    const now = timestamp || performance.now();

    if (this.#lastTimestamp < 0) {
      this.#lastTimestamp = now;

      return 0;
    }

    const dt = (now - this.#lastTimestamp) / 1000;
    this.#lastTimestamp = now;

    if (this.#heardTime) {
      const heard = this.#heardTime();

      // Nothing is heard yet: nothing moves
      if (heard === null) {
        return dt;
      }

      // The sound went back (the engine looped): the picture follows at once
      if (heard < this.#time - LOOP_BACK && this.#videoElement) {
        this.#videoElement.currentTime = heard;
      }

      this.#time = heard;
      this.#startVideo();
    } else {
      this.#time += dt;
    }

    if (this.#time >= this.#duration && this.#duration > 0) {
      this.#time = this.#duration;
      this.pause();

      return dt;
    }

    this.#notifySubscribers();

    return dt;
  }

  /** Get sync status */
  getSyncStatus() {
    const status = {
      masterTime: this.#time,
      isPlaying: this.#isPlaying,
      subscriberCount: this.#subscribers.size
    };

    if (this.#videoElement) {
      status.videoTime = this.#videoElement.currentTime;
      status.videoDrift = Math.abs(this.#videoElement.currentTime - this.#time) * 1000;
    }

    return status;
  }

  /** Clean up resources */
  dispose() {
    this.#stopSyncMonitor();
    this.#subscribers.clear();
    this.#videoElement = null;
    this.#heardTime = null;
    this.#time = 0;
    this.#duration = 0;
    this.#isPlaying = false;
  }

  #checkSync = () => {
    if (!this.#isPlaying) {
      return;
    }

    const drifts = [];

    if (this.#videoElement && !this.#videoElement.paused && this.#videoElement.readyState >= 2) {
      const videoDrift = Math.abs(this.#videoElement.currentTime - this.#time) * 1000;

      if (videoDrift > this.#syncThresholdMs) {
        drifts.push({ source: 'video', drift: videoDrift });
        this.#videoElement.currentTime = this.#time;
      }
    }

    if (drifts.length > 0) {
      console.warn('[MasterClock] Sync correction:', drifts);
    }
  };

  /** The video starts with the first sound heard, where the clock is */
  #startVideo() {
    const video = this.#videoElement;

    if (video?.paused && video.currentSrc) {
      video.play().catch(error => console.warn('[MasterClock] Video did not start:', error));
    }
  }

  #startSyncMonitor() {
    if (this.#syncCheckTimer) {
      return;
    }

    this.#syncCheckTimer = setInterval(this.#checkSync, this.#syncCheckInterval);
  }

  #stopSyncMonitor() {
    if (this.#syncCheckTimer) {
      clearInterval(this.#syncCheckTimer);
      this.#syncCheckTimer = null;
    }
  }

  #notifySubscribers() {
    this.#subscribers.forEach(callback => {
      try {
        callback(this.#time, this.#isPlaying, this.#duration);
      } catch (error) {
        console.error('[MasterClock] Subscriber error:', error);
      }
    });
  }
}

export default new MasterClock();
