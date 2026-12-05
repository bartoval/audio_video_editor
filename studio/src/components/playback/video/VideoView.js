import { createElement, View, createFileInput } from '../../../lib';
import { UPLOAD, CSS_CLASS } from '../../../config/ui';
import {
  createPlayer,
  createMissingOverlay,
  createEmptyState,
  createUploadProgress,
  createVideoActions,
  createSceneProgress
} from './view';

export default class VideoView extends View {
  #$videoContainer = null;
  #$uploaderContainer = null;
  #$fileInput = null;
  #player = null;
  #missingOverlay = null;
  #emptyState = null;
  #uploadProgress = null;
  #videoActions = null;
  #sceneProgress = null;

  handlers = {};

  constructor($parent) {
    super($parent);
  }

  render() {
    this.#$fileInput = createFileInput({
      accept: UPLOAD.VIDEO_EXTENSIONS,
      parent: this.$parent
    });

    this.#$fileInput.addEventListener('change', event => {
      this.handlers.onFileSelect?.(event.target.files);
      event.target.value = '';
    });

    this.#$videoContainer = createElement('div', {
      className: `${CSS_CLASS.VIDEO_CONTAINER} ${CSS_CLASS.HIDE}`,
      parent: this.$parent
    });

    this.#player = createPlayer(this.#$videoContainer);
    // A <source> that fails does not bubble its error: caught on the way down
    this.#player.el.addEventListener('error', () => this.handlers.onPlaybackError?.(), true);
    this.#missingOverlay = createMissingOverlay(this.#$videoContainer);
    this.#sceneProgress = createSceneProgress(this.#$videoContainer);
    this.#sceneProgress.bind({ onCancel: () => this.handlers.onSceneCancel?.() });

    this.#$uploaderContainer = createElement('div', {
      className: CSS_CLASS.VIDEO_UPLOADER,
      parent: this.$parent
    });

    this.#emptyState = createEmptyState(this.#$uploaderContainer);
    this.#emptyState.bind({
      onImport: () => this.openFilePicker()
    });

    this.#uploadProgress = createUploadProgress(this.#$uploaderContainer);

    this.#videoActions = createVideoActions(this.#$uploaderContainer);
    this.#videoActions.bind({
      onChange: () => this.openFilePicker(),
      onDelete: () => this.handlers.onDelete?.(),
      onSceneDetect: () => this.handlers.onSceneDetect?.(),
      onSceneCancel: () => this.handlers.onSceneCancel?.()
    });

    this.$node = this.#$videoContainer;
  }

  openFilePicker() {
    this.#$fileInput?.click();
  }

  show() {
    this.#$videoContainer.classList.remove(CSS_CLASS.HIDE);
  }

  hide() {
    this.#$videoContainer.classList.add(CSS_CLASS.HIDE);
  }

  setLoading(isLoading) {
    this.#$videoContainer.classList.toggle(CSS_CLASS.LOADING, isLoading);
  }

  /**
   * The film's shape, "16:9": the video takes the column's width and this height (video.css)
   * @param {string} ratio
   */
  setDisplayAspectRatio(ratio) {
    const [width, height] = String(ratio).split(':').map(Number);
    if (width > 0 && height > 0) {
      this.#$videoContainer.style.setProperty('--video-aspect', `${width} / ${height}`);
    }
  }

  getPlayerElement() {
    return this.#player.el;
  }

  setSrc(url) {
    this.#player.setSrc(url);
  }

  /** @param {boolean} muted */
  setMuted(muted) {
    this.#player.setMuted(muted);
  }

  play() {
    this.#player.play();
  }

  pause() {
    this.#player.pause();
  }

  setCurrentTime(time) {
    this.#player.setCurrentTime(time);
  }

  isPlaying() {
    return this.#player.isPlaying();
  }

  resetPlayer() {
    this.#player.reset();
    this.setLoading(true);
  }

  showMissingOverlay() {
    this.#missingOverlay.show();
    this.#player.hide();
  }

  hideMissingOverlay() {
    this.#missingOverlay.hide();
    this.#player.show();
  }

  showEmptyState() {
    this.#emptyState.show();
    this.#videoActions.hide();
    this.#uploadProgress.hide();
  }

  showVideoActions() {
    this.#emptyState.hide();
    this.#uploadProgress.hide();
    this.#videoActions.show();
  }

  showUploadProgress(fileName, fileSize) {
    this.#emptyState.hide();
    this.#videoActions.hide();
    this.#uploadProgress.show(fileName, fileSize);
  }

  updateUploadProgress(percent, fileName) {
    this.#uploadProgress.updateProgress(percent, fileName);
  }

  hideUploadProgress() {
    this.#uploadProgress.hide();
  }

  /** @param {number | null} progress - scene detection, 0 to 1, or null when none runs */
  setSceneProgress(progress) {
    this.#sceneProgress.setProgress(progress);
    this.#videoActions.setSceneDetecting(progress !== null);
  }
}
