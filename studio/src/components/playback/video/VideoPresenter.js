import Mediator from '../../Mediator';
import ConfirmModal from '../../core/ConfirmModal';
import { getUuid } from '../../../services/workspace';
import IndexedDB from '../../../services/local/IndexedDB';
import * as LocalMedia from '../../../services/local/LocalMedia';
import { MasterClock } from '../../../lib';
import {
  ERROR_CONTEXT,
  EVENT,
  LABEL,
  NOTIFY_TYPE,
  audioOnlyDuration
} from '../../../config/constants';
import { migrateProject, selectors } from '../../../project';
import ErrorHandler from '../../../services/ErrorHandler';
import * as EventService from '../../../services/EventService';
import * as JobTrackerService from '../../../services/JobTrackerService';
import { uiStore } from '../../../store';
import { detectScenes } from '../../../lib/video/detectScenes';
import VideoView from './VideoView';
import VideoUpload from './VideoUpload';

export default class VideoPresenter {
  #view = null;
  #localUrl = null;
  #upload = null;
  #hasVideo = false;
  /** The project has a video, its file on this device or not */
  #expectsVideo = false;
  #unsubscribeJobs = null;

  constructor($parent) {
    this.#view = new VideoView($parent);
    this.#upload = new VideoUpload();

    this.#upload.setView(this.#view);
    this.#upload.setCallbacks({
      onLoadVideo: () => Mediator.attachVideo()
    });

    this.#view.render();
    this.#bindViewHandlers();
    this.#bindEvents();

    Mediator.registerVideo(this);
  }

  #bindViewHandlers() {
    this.#view.handlers = {
      onPlaybackError: () => this.#handlePlaybackError(),
      onFileSelect: files => this.#upload.handleFileSelect(files),
      onDelete: () => this.#handleDelete(),
      onSceneDetect: () => this.#handleSceneDetect(),
      onSceneCancel: () => this.#cancelSceneDetect(),
      // LayoutManager sizes the panels around the video
      onResize: height => EventService.emitLocal(EVENT.LAYOUT_RESIZE, { height }),
      onResized: size => EventService.emitLocal(EVENT.VIDEO_RESIZED, size)
    };
  }

  #bindEvents() {
    // Scene detection shows its progress on the video
    this.#unsubscribeJobs = JobTrackerService.subscribe(() =>
      this.#view.setSceneProgress(this.#sceneJob()?.progress ?? null)
    );
  }

  /** The scene detection running on this project, if any */
  #sceneJob() {
    return JobTrackerService.find('scenes', getUuid());
  }

  #cancelSceneDetect() {
    const job = this.#sceneJob();
    if (job) JobTrackerService.cancel(job.jobId);
  }

  hasVideo() {
    return this.#hasVideo;
  }

  resize(height = 0) {
    this.#view.resize(height);
  }

  async load() {
    try {
      const project = await IndexedDB.getWorkspace(getUuid());
      const response = project?.videoInfo;
      if (!response) {
        this.#hasVideo = false;
        throw Error('no video found');
      }

      this.#hasVideo = false;
      this.#view.setLoading(false);
      this.#view.show();
      this.#view.hideMissingOverlay();

      // A video whose length is unknown: as long as the project's clips
      const duration =
        response.duration > 0
          ? response.duration / 1000
          : audioOnlyDuration(
              selectors.projectDuration(migrateProject(project, { video: null }).project)
            );
      const displayAspectRatio = response.displayAspectRatio || '16:9';
      this.#view.setDisplayAspectRatio(displayAspectRatio);
      this.#expectsVideo = true;

      if (this.#localUrl) URL.revokeObjectURL(this.#localUrl);
      this.#localUrl = null;
      const local = response.localMediaId
        ? await LocalMedia.get(getUuid(), response.localMediaId)
        : null;
      if (local?.blob) this.#localUrl = URL.createObjectURL(local.blob);
      const videoSrc = this.#localUrl;
      this.#view.setMuted(Boolean(response.isMuteVideo));
      this.#hasVideo = Boolean(videoSrc);
      if (videoSrc) {
        this.#view.setSrc(videoSrc);
      } else {
        // A missing file must not block the editor: the overlay says to import it again
        this.#view.resetPlayer();
        this.#view.setLoading(false);
        this.#view.showMissingOverlay();
      }
      this.#view.resize();

      MasterClock.registerVideo(videoSrc ? this.#view.getPlayerElement() : null);
      this.#view.showVideoActions();

      return { url: videoSrc, duration, displayAspectRatio };
    } catch (err) {
      this.#hasVideo = false;
      this.#showNoVideo();

      throw err;
    }
  }

  /** No video: the place to import one */
  #showNoVideo() {
    this.#view.hide();
    this.#view.showEmptyState();
  }

  #handlePlaybackError = () => {
    if (this.#expectsVideo) this.#view.showMissingOverlay();
  };

  /** Find the cuts of the video on this device; they become scene markers */
  async #handleSceneDetect() {
    if (this.#sceneJob()) return;

    const jobId = crypto.randomUUID();
    const controller = new AbortController();
    JobTrackerService.track(
      jobId,
      { type: 'scenes', target: getUuid() },
      { onCancel: () => controller.abort() }
    );
    const onProgress = progress => JobTrackerService.setProgress(jobId, progress);

    try {
      const scenes = await detectScenes(await LocalMedia.videoFile(), {
        onProgress,
        signal: controller.signal
      });
      uiStore.actions.pushToast({ type: NOTIFY_TYPE.SUCCESS, msg: LABEL.SCENE_DETECTION_READY });
      EventService.emitLocal(EVENT.SCENE_DETECTION_READY, { scenes });
    } catch (error) {
      if (!controller.signal.aborted) ErrorHandler.handle(error, ERROR_CONTEXT.SCENE_DETECTION);
    } finally {
      JobTrackerService.finish(jobId);
    }
  }

  async #handleDelete() {
    const confirmed = await ConfirmModal.show({
      title: LABEL.DELETE_VIDEO,
      message: LABEL.DELETE_VIDEO + '?',
      confirmText: LABEL.DELETE,
      danger: true
    });

    if (!confirmed) return;

    try {
      const previous = await IndexedDB.getWorkspace(getUuid());
      await IndexedDB.saveWorkspace(getUuid(), { videoInfo: null });
      if (previous?.videoInfo?.localMediaId)
        await LocalMedia.remove(getUuid(), previous.videoInfo.localMediaId);
      if (this.#localUrl) URL.revokeObjectURL(this.#localUrl);
      this.#localUrl = null;
      this.#view.resetPlayer();
      this.#hasVideo = false;
      this.#expectsVideo = false;
      Mediator.onVideoDeleted();
      this.#showNoVideo();
    } catch (err) {
      console.error('Failed to delete video:', err);
    }
  }

  setCurrentTime(time) {
    if (isNaN(time) || time < 0) {
      throw new Error('wrong input: current time is ' + time);
    }

    if (this.#hasVideo) this.#view.setCurrentTime(time);
    return true;
  }

  isPlaying() {
    return this.#view.isPlaying();
  }

  play() {
    if (this.#hasVideo) this.#view.play();
    return true;
  }

  stop(time) {
    if (isNaN(time) || time < 0) {
      throw new Error('wrong input: current time is ' + time);
    }

    this.#view.pause();
    if (this.#hasVideo) this.#view.setCurrentTime(time);
    return true;
  }

  destroy() {
    if (this.#localUrl) URL.revokeObjectURL(this.#localUrl);
    this.#unsubscribeJobs?.();
  }
}
