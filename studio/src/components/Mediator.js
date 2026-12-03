// @ts-check

/**
 * Mediator - central coordinator for component communication
 *
 * Implements mediator pattern to decouple components. Handles:
 * - Component registration (video, player, navigator, uploader)
 * - Playback control delegation to PlaybackController
 * - Video loading and lifecycle events
 * - Event bus wiring for cross-component communication
 */
import { EVENT, WARNING, audioOnlyDuration } from '../config/constants';
import LayoutManager from '../services/LayoutManager';
import PlaybackController from '../services/PlaybackController';
import * as EventService from '../services/EventService';
import { uiStore } from '../store';
import { MasterClock } from '../lib';
import { migrateProject, project, selectors } from '../project';

class Mediator {
  /** @type {any} */
  #player = null;
  /** @type {any} */
  #navigator = null;
  /** @type {any} */
  #video = null;
  /** @type {any} */
  #uploader = null;

  constructor() {
    LayoutManager.init();
    PlaybackController.startLoop();
  }

  /** @param {any} videoInstance */
  registerVideo(videoInstance) {
    this.#video = videoInstance;
    LayoutManager.registerVideo(videoInstance);
    PlaybackController.registerVideo(videoInstance);
  }

  /** @param {any} playerInstance */
  registerPlayer(playerInstance) {
    this.#player = playerInstance;
    LayoutManager.registerPlayer(playerInstance);
  }

  /** @param {any} navigatorInstance */
  registerNavigator(navigatorInstance) {
    this.#navigator = navigatorInstance;
    LayoutManager.registerNavigator(navigatorInstance);
    PlaybackController.registerNavigator(navigatorInstance);
  }

  /** @param {any} uploaderInstance */
  registerUploader(uploaderInstance) {
    this.#uploader = uploaderInstance;
  }

  hasVideo() {
    return Boolean(project.getProject().video);
  }

  /**
   * Open a saved project (api.load): with its video when it has one, else audio only
   * @param {Object} [saved]
   */
  open(saved = {}) {
    return saved.hasVideo ? this.onLoadVideo(saved) : this.initAudioOnly(saved);
  }

  /**
   * Load the video, then open the saved project with the facts of its file
   * @param {Object} [saved] - the saved project
   */
  onLoadVideo(saved = {}) {
    return this.#showVideo(videoFacts => this.#openProject({ ...saved, videoFacts }));
  }

  /**
   * A video imported into the open project: the project stays as it is, with its unsaved
   * changes and its undo history; only the facts of the new file change
   */
  attachVideo() {
    return this.#showVideo(videoFacts =>
      project.execute({ type: 'project.setVideo', video: videoFacts }, { record: false })
    );
  }

  /**
   * @param {(videoFacts: { duration: number, displayAspectRatio: string }) => void} openWith
   */
  async #showVideo(openWith) {
    try {
      const { duration, displayAspectRatio } = await this.#video.load();

      openWith({ duration, displayAspectRatio });
      PlaybackController.init(duration);
      this.#player.init(duration, { displayAspectRatio });
      await this.#navigator.init(duration);
      LayoutManager.resize();

      EventService.emitLocal(EVENT.VIDEO_LOADED, { duration });

      const audioEnd = selectors.projectDuration({ ...project.getProject(), video: null });

      if (audioEnd > duration) {
        uiStore.actions.pushToast({
          type: 'warning',
          msg: WARNING.AUDIO_EXCEEDS_VIDEO
        });
      }

      return { success: true };
    } catch (err) {
      if (this.#uploader) {
        EventService.emitLocal(EVENT.VIDEO_DELETED);
      }

      throw err;
    }
  }

  /**
   * Open the project without a video
   * @param {Object} [config] - the saved project
   */
  async initAudioOnly(config = {}) {
    // Without a video the timeline ends after the last clip
    const maxAudioEnd = selectors.projectDuration(migrateProject(config, { video: null }).project);
    const duration = audioOnlyDuration(maxAudioEnd);

    PlaybackController.init(duration);
    this.#player.initAudioOnly(duration);

    this.#openProject(config);
    await this.#navigator.init(duration);

    LayoutManager.resize();

    return { success: true };
  }

  onVideoDeleted() {
    if (this.#navigator) {
      this.#navigator.setThumbsLoading(true);
      this.#fitAudioOnlyDuration();
    }

    if (this.#uploader) {
      this.#uploader.showEmptyState();
    }

    // The file is gone: not a change undo could take back
    project.execute({ type: 'project.clearVideo' }, { record: false });
    EventService.emitLocal(EVENT.VIDEO_DELETED);
  }

  /** Clips added, moved, resized, stretched or removed: without a video the timeline follows them */
  onClipsChanged() {
    if (!this.hasVideo()) {
      this.#fitAudioOnlyDuration();
    }
  }

  /** Without a video the timeline ends after the last clip of the project */
  #fitAudioOnlyDuration() {
    const duration = audioOnlyDuration(selectors.projectDuration(project.getProject()));

    if (!this.#navigator || duration === this.#navigator.getDuration()) {
      return;
    }

    MasterClock.setDuration(duration);
    this.#navigator.updateDuration(duration);
  }

  /**
   * The saved project opens in the project store, with the facts of its video file when
   * one loaded; the timeline and the markers draw it from there
   * @param {Object} saved
   */
  #openProject(saved) {
    project.load(migrateProject(saved, { video: saved.videoFacts ?? null }).project);
  }
}

export default new Mediator();
