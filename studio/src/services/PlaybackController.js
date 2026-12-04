// @ts-check

/**
 * PlaybackController - facade for playback services
 *
 * The one entry point for playback; it delegates to:
 * - MasterClock: time, playing state and length (playbackStore mirrors them)
 * - playbackStore: the loop and its time slice
 * - PlaybackLoop: RAF update loop
 * - PlaybackCommands: play/pause/seek/skip actions
 */
import { PlaybackLoop, PlaybackCommands } from './playback';
import { playbackStore } from '../store';
import { MasterClock } from '../lib';

class PlaybackController {
  constructor() {
    PlaybackLoop.setOnUpdate(time => this.#onLoopUpdate(time));
    PlaybackLoop.setOnEndReached(() => this.#onEndReached());
  }

  /** @param {HTMLVideoElement} video */
  registerVideo(video) {
    PlaybackCommands.registerVideo(video);
  }

  /** @param {any} navigator */
  registerNavigator(navigator) {
    PlaybackCommands.registerNavigator(navigator);
  }

  /** @param {number} sec */
  init(sec) {
    PlaybackCommands.stop();
    MasterClock.init(sec);
    playbackStore.actions.resetLoop();

    return true;
  }

  /**
   * A new length for the timeline, playback going on
   * @param {number} sec
   */
  setDuration(sec) {
    MasterClock.setDuration(sec);
  }

  play() {
    return PlaybackCommands.play();
  }

  pause() {
    return PlaybackCommands.pause();
  }

  /** @param {boolean} [isScene] */
  resetPlayback(isScene = false) {
    return PlaybackCommands.reset(isScene);
  }

  rewind() {
    return PlaybackCommands.rewind();
  }

  fastForward() {
    return PlaybackCommands.fastForward();
  }

  /** @param {number} [seconds] */
  skipBack(seconds = 5) {
    return PlaybackCommands.skipBack(seconds);
  }

  /** @param {number} [seconds] */
  skipForward(seconds = 5) {
    return PlaybackCommands.skipForward(seconds);
  }

  /** @param {number} time */
  moveFromPlayer(time) {
    return PlaybackCommands.moveFromPlayer(time);
  }

  /** @param {number} time */
  moveFromNavigator(time) {
    return PlaybackCommands.moveFromNavigator(time);
  }

  startLoop() {
    PlaybackLoop.start();
  }

  /** @param {number} time */
  #onLoopUpdate(time) {
    PlaybackCommands.updateFrame(time);
  }

  #onEndReached() {
    PlaybackCommands.pause();
  }
}

export default new PlaybackController();
