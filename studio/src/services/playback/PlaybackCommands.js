/**
 * PlaybackCommands - playback actions (play/pause/seek/skip)
 *
 * Time and playing state belong to MasterClock: the commands drive it, the audio
 * engine and the video together. playbackStore mirrors the clock for the UI.
 */
import { MasterClock } from '../../lib';
import audioEngine from '../audioEngine';
import { playbackStore } from '../../store';

class PlaybackCommands {
  #video = null;
  #navigator = null;
  #prevTime = 0;

  // Component Registration

  registerVideo(video) {
    this.#video = video;
  }

  registerNavigator(navigator) {
    this.#navigator = navigator;
  }

  // Core Playback

  play() {
    // Play video if available
    if (this.#video?.hasVideo?.()) {
      if (!this.#video.isPlaying()) {
        this.#video.play();
      }
    }

    const state = playbackStore.getState();

    if (!state.isPlaying) {
      setTimeout(() => {
        audioEngine.play();
        MasterClock.play();
      }, 0);
    }

    return true;
  }

  pause() {
    const time = MasterClock.getTime();

    MasterClock.pause();
    audioEngine.pause(time);

    if (this.#video) {
      this.#video.stop(time);
    }

    return true;
  }

  reset(isScene = false) {
    const state = playbackStore.getState();
    const { start } = state.timeSlice;

    if (!isScene) {
      playbackStore.actions.resetTimeSlice();
    }

    const seekTime = isScene ? start : 0;

    MasterClock.pause();
    MasterClock.seekTo(seekTime);
    audioEngine.pause(seekTime);

    if (this.#video?.hasVideo?.()) {
      this.#video.stop(seekTime);
    }

    if (this.#navigator) {
      this.#navigator.moveTo(seekTime);
    }

    return true;
  }

  stop() {
    MasterClock.stop();
    audioEngine.stop();
  }

  // Seek Operations

  rewind() {
    return this.#seekToTime(0);
  }

  fastForward() {
    const state = playbackStore.getState();

    return this.#seekToTime(Math.max(0, state.duration - 0.1));
  }

  skipBack(seconds = 5) {
    const state = playbackStore.getState();
    const time = Math.max(0, state.time - seconds);

    return this.#seekToTime(time);
  }

  skipForward(seconds = 5) {
    const state = playbackStore.getState();
    const time = Math.min(state.duration, state.time + seconds);

    return this.#seekToTime(time);
  }

  seekTo(time) {
    return this.#seekToTime(time);
  }

  #seekToTime(time) {
    MasterClock.pause();
    MasterClock.seekTo(time);
    audioEngine.pause(time);

    if (this.#video) {
      this.#video.stop(time);
    }

    if (this.#navigator) {
      this.#navigator.moveTo(time);
    }

    return true;
  }

  // Scrubber Movement (from Player or Navigator)

  moveFromPlayer(time) {
    if (this.#navigator) {
      this.#navigator.moveTo(time);
    }

    MasterClock.pause();
    MasterClock.seekTo(time);
    audioEngine.pause(time);

    if (this.#video) {
      this.#video.stop(time);
    }

    return true;
  }

  moveFromNavigator(time) {
    MasterClock.pause();
    MasterClock.seekTo(time);
    audioEngine.pause(time);

    if (this.#video) {
      this.#video.stop(time);
    }

    return true;
  }

  // Update (called by loop)

  updateFrame(time) {
    const state = playbackStore.getState();
    const { start, end } = state.timeSlice;

    const crossedEndBoundary = this.#prevTime <= end && time > end;

    if (state.isLoopEnabled && crossedEndBoundary && time < state.duration - 0.2) {
      audioEngine.pause(start);
      audioEngine.play();

      MasterClock.seekTo(start);

      if (this.#video) {
        this.#video.setCurrentTime(start);
      }

      if (this.#navigator) {
        this.#navigator.moveTo(start);
      }

      this.#prevTime = start;

      return;
    }

    this.#prevTime = time;

    if (this.#navigator) {
      this.#navigator.updateFrame(time);
    }
  }

  // Cleanup

  cleanup() {
    this.stop();

    if (this.#video) {
      this.#video.reset();
    }

    if (this.#navigator) {
      this.#navigator.clear();
    }

    // Reset to empty state
    MasterClock.init(0);
  }
}

export default new PlaybackCommands();
