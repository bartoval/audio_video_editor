// @ts-check

/** Player presenter - orchestrates playback controls and syncs with engine */
import { createElement } from '../../lib';
import { EVENT } from '../../config/constants';
import * as EventService from '../../services/EventService';
import Mediator from '../Mediator';
import PlaybackController from '../../services/PlaybackController';
import { project } from '../../project';
import { createControlBar } from './view';
import { playbackStore, uiStore } from '../../store';

/**
 * @typedef {Object} PlayerState
 * @property {boolean} isPlaying
 * @property {number} currentTime
 * @property {number} duration
 * @property {string} aspectRatio
 * @property {boolean} disabled
 * @property {Error | null} error
 * @property {boolean} hasMarkers
 * @property {boolean} canLoop - two markers at least: the loop is between the first two
 * @property {boolean} isLoopActive
 * @property {boolean} mixerOpen - the Mixer's drawer under the timeline
 */

export default class PlayerPresenter {
  /** @type {ReturnType<typeof createControlBar> | null} */
  #controlBar = null;
  /** @type {ResizeObserver | null} */
  #sizeObserver = null;
  /** @type {HTMLElement | null} */
  #$container = null;
  /** @type {(() => void) | null} */
  #unsubscribeMarkersChanged = null;
  /** @type {(() => void) | null} */
  #unsubscribePlaybackStore = null;
  /** @type {(() => void) | null} */
  #unsubscribeUiStore = null;
  /** @type {PlayerState} */
  #state = {
    isPlaying: false,
    currentTime: 0,
    duration: 0,
    aspectRatio: '',
    disabled: false,
    error: null,
    hasMarkers: false,
    canLoop: false,
    isLoopActive: false,
    mixerOpen: false
  };

  /**
   * A bar of controls over the timeline, a window of its own
   * @param {HTMLElement} $parent
   */
  constructor($parent) {
    this.#initView($parent);
    this.#registerWithMediator();
    this.#registerEventListeners();
  }

  #registerEventListeners() {
    // The marker buttons follow the markers of the project
    const followMarkers = current =>
      this.setState({
        hasMarkers: current.markers.length > 0,
        canLoop: current.markers.length >= 2
      });
    followMarkers(project.getProject());
    this.#unsubscribeMarkersChanged = project.subscribe(followMarkers);

    // The Mixer's button is lit while its drawer is open, whoever opened or closed it
    const followMixer = () => {
      const { mixerOpen } = uiStore.getState();
      if (mixerOpen !== this.#state.mixerOpen) this.setState({ mixerOpen });
    };
    this.#unsubscribeUiStore = uiStore.subscribe(followMixer);

    this.#unsubscribePlaybackStore = playbackStore.subscribe(() => {
      const { isPlaying, time, isLoopEnabled, duration } = playbackStore.getState();

      const updates = {};

      if (isPlaying !== this.#state.isPlaying) {
        updates.isPlaying = isPlaying;
      }

      if (time !== this.#state.currentTime) {
        updates.currentTime = time;
      }

      if (isLoopEnabled !== this.#state.isLoopActive) {
        updates.isLoopActive = isLoopEnabled;
      }

      // Without a video the length follows the clips
      if (duration > 0 && duration !== this.#state.duration) {
        updates.duration = duration;
      }

      if (Object.keys(updates).length > 0) {
        this.setState(updates);
      }
    });
  }

  /** @param {HTMLElement} $parent */
  #initView($parent) {
    this.#$container = createElement('div', {
      className: 'player-panel surface surface--window',
      parent: $parent
    });
    // Its progress bar follows its own width, whatever room the layout gives it
    this.#sizeObserver = new ResizeObserver(() => this.resize());
    this.#sizeObserver.observe(this.#$container);

    this.#controlBar = createControlBar(this.#$container);
    this.#controlBar.bind({
      onPlay: () => this.#handlePlay(),
      onPause: () => this.#handlePause(),
      onStop: () => this.#handleStop(),
      onRewind: () => this.#handleRewind(),
      onSkipBack: seconds => this.#handleSkipBack(seconds),
      onSkipForward: seconds => this.#handleSkipForward(seconds),
      onFastForward: () => this.#handleFastForward(),
      onScrub: time => this.#handleScrub(time),
      onScrubbing: time => this.#handleScrubbing(time),
      onMarkerPrevious: () => this.#handleMarkerPrevious(),
      onMarkerNext: () => this.#handleMarkerNext(),
      onLoopToggle: () => this.#handleLoopToggle(),
      onMixerToggle: () => uiStore.actions.setMixerOpen(!uiStore.getState().mixerOpen)
    });

    // Render the initial state: the store subscription only forwards changes,
    // so without this the timer keeps its "--:--.--" placeholder until playback starts.
    this.#controlBar.setState({ currentTime: this.#state.currentTime });
  }

  #registerWithMediator() {
    Mediator.registerPlayer(this);
  }

  #isDisabled() {
    return this.#state.disabled || this.#state.error;
  }

  #handlePlay() {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.play();
  }

  #handlePause() {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.pause();
  }

  #handleStop() {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.resetPlayback();
  }

  #handleRewind() {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.rewind();
  }

  /** @param {number} seconds */
  #handleSkipBack(seconds) {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.skipBack(seconds);
  }

  /** @param {number} seconds */
  #handleSkipForward(seconds) {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.skipForward(seconds);
  }

  #handleFastForward() {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.fastForward();
  }

  /** @param {number} time */
  #handleScrub(time) {
    if (this.#isDisabled()) {
      return;
    }

    PlaybackController.moveFromPlayer(time);
  }

  /** @param {number} _time */
  #handleScrubbing(_time) {
    // Scrubbing state is handled by playbackStore via pause
  }

  #handleMarkerPrevious() {
    if (this.#isDisabled()) {
      return;
    }

    EventService.emitLocal(EVENT.MARKER_PREVIOUS);
  }

  #handleMarkerNext() {
    if (this.#isDisabled()) {
      return;
    }

    EventService.emitLocal(EVENT.MARKER_NEXT);
  }

  #handleLoopToggle() {
    if (this.#isDisabled()) {
      return;
    }

    EventService.emitLocal(EVENT.LOOP_TOGGLE);
  }

  /**
   * @param {number} duration
   * @param {{ displayAspectRatio?: string }} [metaInfo]
   */
  init(duration, metaInfo) {
    this.setState({
      duration,
      aspectRatio: metaInfo?.displayAspectRatio || '',
      disabled: false,
      error: null
    });
  }

  /** @param {number} duration */
  initAudioOnly(duration) {
    this.setState({
      duration,
      aspectRatio: '',
      disabled: false,
      error: null
    });
  }

  resize() {
    return this.#controlBar.resize();
  }

  /** @param {Partial<PlayerState>} partialState */
  setState(partialState) {
    this.#state = { ...this.#state, ...partialState };
    this.#controlBar.setState(partialState);
  }

  getState() {
    return { ...this.#state };
  }

  /** @param {boolean} disabled */
  setDisabled(disabled) {
    this.setState({ disabled });
  }

  /** @param {Error | null} error */
  setError(error) {
    this.setState({ error, disabled: !!error });
  }

  destroy() {
    this.#sizeObserver?.disconnect();
    this.#unsubscribeMarkersChanged?.();
    this.#unsubscribePlaybackStore?.();
    this.#unsubscribeUiStore?.();
    this.#controlBar?.destroy();
    this.#$container?.remove();
  }
}
