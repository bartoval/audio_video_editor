import Mediator from '../../Mediator';
import ConfirmModal from '../../core/ConfirmModal';
import { getUuid } from '../../../services/workspace';
import IndexedDB from '../../../services/local/IndexedDB';
import * as LocalMedia from '../../../services/local/LocalMedia';
import { MasterClock } from '../../../lib';
import { AUDIO_ONLY, ERROR_CONTEXT, EVENT, LABEL, NOTIFY_TYPE } from '../../../config/constants';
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
  #duration = 0;
  /** The project has a video, its file on this device or not */
  #expectsVideo = false;
  #unsubscribeVideoLoaded = null;
  #unsubscribeVideoDeleted = null;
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
    Mediator.registerUploader(this);
  }

  #bindViewHandlers() {
    this.#view.getPlayerElement().addEventListener('error', this.#handlePlaybackError, true);
    this.#view.handlers = {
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
    this.#unsubscribeVideoLoaded = EventService.on(EVENT.VIDEO_LOADED, () => {
      this.#view.showVideoActions();
    });

    this.#unsubscribeVideoDeleted = EventService.on(EVENT.VIDEO_DELETED, () => {
      this.#view.hide();
      this.#view.showEmptyState();
    });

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

  show() {
    this.#view.show();
  }

  hide() {
    this.#view.hide();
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

      const duration =
        response.duration > 0
          ? response.duration / 1000
          : (project?.tracks || []).reduce(
              (max, track) => Math.max(max, (track.startTime || 0) + (track.durationTime || 0)),
              AUDIO_ONLY.DEFAULT_DURATION
            );
      this.#duration = duration;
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
      this.#view.getPlayerElement().volume = response.isMuteVideo ? 0 : 1;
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

      return { url: videoSrc, duration, displayAspectRatio };
    } catch (err) {
      this.#hasVideo = false;
      this.#view.hide();

      throw err;
    }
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
    } catch (err) {
      console.error('Failed to delete video:', err);
    }
  }

  getDuration() {
    const duration = this.#view.getDuration();
    return this.#hasVideo && Number.isFinite(duration) ? duration : this.#duration;
  }

  setCurrentTime(time) {
    if (isNaN(time) || time < 0) {
      throw new Error('wrong input: current time is ' + time);
    }

    if (this.#hasVideo) this.#view.setCurrentTime(time);
    return true;
  }

  getCurrentTime() {
    return this.#view.getCurrentTime();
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

  reset() {
    this.#view.resetPlayer();
    this.#hasVideo = false;
  }

  showEmptyState() {
    this.#view.showEmptyState();
  }

  isActive() {
    return this.#upload.isActive();
  }

  openFilePicker() {
    this.#view.openFilePicker();
  }

  destroy() {
    if (this.#localUrl) URL.revokeObjectURL(this.#localUrl);
    this.#view.getPlayerElement().removeEventListener('error', this.#handlePlaybackError, true);
    this.#unsubscribeVideoLoaded?.();
    this.#unsubscribeVideoDeleted?.();
    this.#unsubscribeJobs?.();
  }
}
