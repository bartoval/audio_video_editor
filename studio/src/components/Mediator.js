// @ts-check

/**
 * Mediator - opens a project, with its video or audio only, and keeps the timeline as long as
 * the video, or, without one, as its clips. The video, the player and the navigator register
 * here; playback hears of them through PlaybackController.
 */
import { WARNING, audioOnlyDuration } from '../config/constants';
import PlaybackController from '../services/PlaybackController';
import { uiStore } from '../store';
import { MasterClock } from '../lib';
import { migrateProject, project, selectors } from '../project';

class Mediator {
  /** @type {any} */
  #player = null;
  /** @type {any} */
  #navigator = null;
  /** The audio-only timeline's length comes from its clips; false: an empty project's placeholder */
  #lengthFromClips = false;
  /** @type {any} */
  #video = null;

  /** @param {any} videoInstance */
  registerVideo(videoInstance) {
    this.#video = videoInstance;
    PlaybackController.registerVideo(videoInstance);
  }

  /** @param {any} playerInstance */
  registerPlayer(playerInstance) {
    this.#player = playerInstance;
  }

  /** @param {any} navigatorInstance */
  registerNavigator(navigatorInstance) {
    this.#navigator = navigatorInstance;
    PlaybackController.registerNavigator(navigatorInstance);
    // Clips added, moved, stretched or removed, an undo, a load: without a video the
    // timeline follows them
    project.subscribe(() => this.#fitAudioOnlyDuration({ grow: true }));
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
    const { duration, displayAspectRatio } = await this.#video.load();

    openWith({ duration, displayAspectRatio });
    PlaybackController.init(duration);
    this.#player.init(duration, { displayAspectRatio });
    await this.#navigator.init(duration);

    const audioEnd = selectors.projectDuration({ ...project.getProject(), video: null });

    if (audioEnd > duration) {
      uiStore.actions.pushToast({
        type: 'warning',
        msg: WARNING.AUDIO_EXCEEDS_VIDEO
      });
    }

    return { success: true };
  }

  /**
   * Open the project without a video
   * @param {Object} [config] - the saved project
   */
  async initAudioOnly(config = {}) {
    // Without a video the timeline ends after the last clip
    const maxAudioEnd = selectors.projectDuration(migrateProject(config, { video: null }).project);
    const duration = audioOnlyDuration(maxAudioEnd);
    this.#lengthFromClips = maxAudioEnd > 0;

    PlaybackController.init(duration);
    this.#player.initAudioOnly(duration);

    this.#openProject(config);
    await this.#navigator.init(duration);

    return { success: true };
  }

  /** The video file was deleted: the timeline goes on with the clips only */
  onVideoDeleted() {
    this.#navigator?.setThumbsLoading(true);
    // The file is gone: not a change undo could take back. Without the video the timeline
    // ends after the clips.
    project.execute({ type: 'project.clearVideo' }, { record: false });
    this.#fitAudioOnlyDuration();
  }

  /** The audio-only timeline ends after its last clip again (Fit) */
  fitTimelineToClips() {
    this.#fitAudioOnlyDuration();
  }

  /**
   * Without a video the timeline ends after the last clip of the project. While the project
   * changes it only grows: a shorter one would rescale the view under an edit just made. An
   * empty project's length is a placeholder its first clips replace.
   * @param {{ grow?: boolean }} [options] - grow: never shorter than now
   */
  #fitAudioOnlyDuration({ grow = false } = {}) {
    const current = project.getProject();

    if (current.video) {
      return;
    }

    const clipsEnd = selectors.projectDuration(current);
    const fitted = audioOnlyDuration(clipsEnd);
    const duration =
      grow && this.#lengthFromClips ? Math.max(fitted, MasterClock.getDuration()) : fitted;
    this.#lengthFromClips = clipsEnd > 0;

    // The clock holds the length: nothing to do while it already has this one
    if (!this.#navigator || duration === MasterClock.getDuration()) {
      return;
    }

    PlaybackController.setDuration(duration);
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
