/**
 * PlaybackCommands - playback actions (play/pause/seek/skip)
 *
 * Time, playing state and length belong to MasterClock: the commands read and drive it, the
 * audio engine and the video together. playbackStore mirrors the clock for the UI and owns only
 * the loop and its time slice.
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
    // The video starts with the first sound heard (MasterClock), not before it
    if (!MasterClock.isPlaying()) {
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
    return this.#seekToTime(Math.max(0, MasterClock.getDuration() - 0.1));
  }

  skipBack(seconds = 5) {
    return this.#seekToTime(Math.max(0, MasterClock.getTime() - seconds));
  }

  skipForward(seconds = 5) {
    return this.#seekToTime(Math.min(MasterClock.getDuration(), MasterClock.getTime() + seconds));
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
    // The loop and its slice are playbackStore's; the length is the clock's
    const { isLoopEnabled, timeSlice } = playbackStore.getState();
    const { start, end } = timeSlice;

    const crossedEndBoundary = this.#prevTime <= end && time > end;

    if (isLoopEnabled && crossedEndBoundary && time < MasterClock.getDuration() - 0.2) {
      audioEngine.pause(start);
      audioEngine.play();

      MasterClock.seekTo(start);

      // Paused there: it starts again with the first sound heard (MasterClock)
      if (this.#video) {
        this.#video.stop(start);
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
}

export default new PlaybackCommands();
