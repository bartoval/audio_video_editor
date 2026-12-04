import ErrorHandler from '../../services/ErrorHandler';
import { audioUrl } from '../../services/local/LocalMedia';
import audioEngine from '../../services/audioEngine';

/**
 * LibraryPlaybackEngine - plays a library file from this device through an <audio> element
 */
export default class LibraryPlaybackEngine {
  #$audio = null;
  #isPlaying = false;

  constructor() {
    this.#createAudioElement();
  }

  async play(id, { onReady, onEnded, onTimeUpdate } = {}) {
    try {
      this.#$audio.src = await audioUrl(id);
    } catch (error) {
      ErrorHandler.handle(error);
      onEnded?.();
      return;
    }
    this.#$audio.load();

    this.#$audio.onloadeddata = async () => {
      try {
        await this.#$audio.play();
        this.#isPlaying = true;
        await onReady?.(this.#$audio.duration);
      } catch (error) {
        ErrorHandler.handle(error);
        onEnded?.();
      }
    };

    this.#$audio.ontimeupdate = () => {
      if (this.#isPlaying) {
        onTimeUpdate?.(this.#$audio.currentTime);
      }
    };

    this.#$audio.onended = () => {
      this.#isPlaying = false;
      onEnded?.();
    };
  }

  seek(time) {
    if (this.#$audio) {
      this.#$audio.currentTime = Math.max(0, Math.min(time, this.#$audio.duration || 0));
    }
  }

  /** How loud the file playing is, band by band: the row's frequency bars */
  spectrum() {
    return audioEngine.tap(this.#$audio, 'bands');
  }

  getDuration() {
    return this.#$audio?.duration || 0;
  }

  stop() {
    this.#$audio.pause();
    this.#$audio.currentTime = 0;
    this.#isPlaying = false;
  }

  async togglePlayPause() {
    if (this.#$audio.paused) {
      await this.#$audio.play();
      this.#isPlaying = true;
    } else {
      this.#$audio.pause();
      this.#isPlaying = false;
    }

    return this.#isPlaying;
  }

  isActive() {
    return !this.#$audio.paused;
  }

  #createAudioElement() {
    this.#$audio = document.createElement('audio');
    this.#$audio.preload = 'none';
    this.#$audio.crossOrigin = 'anonymous';
  }

  /** Stop and let go of the file */
  destroy() {
    this.stop();
    this.#$audio.removeAttribute('src');
    this.#$audio.load();
  }
}
