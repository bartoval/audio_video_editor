import { LABEL } from '../../config/constants';
import { escapeHtml } from '../../lib';
import { createDialog, icon } from '../../ui';

/**
 * PreviewModal - export: wait, then play the result with a download
 */
export default class PreviewModal {
  #dialog = null;
  #$video = null;
  #$audio = null;
  #$loader = null;
  #$downloadBtn = null;
  #$actions = null;
  #onClose = null;

  constructor() {
    this.#dialog = createDialog({
      title: LABEL.PREVIEW,
      size: 'fit',
      className: 'preview-modal',
      closeLabel: LABEL.CLOSE,
      onClose: () => this.#handleClosed()
    });
    this.#dialog.body.innerHTML = this.#bodyTemplate();

    this.#$actions = document.createElement('div');
    this.#$actions.className = 'preview-modal-actions';
    this.#$actions.innerHTML = `
      <a class="button button--primary" download="${LABEL.DEFAULT_FILENAME}" data-ref="download">
        ${icon('download')}${LABEL.DOWNLOAD}
      </a>
      <button type="button" class="button" data-action="close">${LABEL.CLOSE}</button>
    `;
    this.#$actions
      .querySelector('[data-action="close"]')
      .addEventListener('click', () => this.hide());

    this.#queryRefs();
  }

  setOnClose(callback) {
    this.#onClose = callback;
  }

  showLoading() {
    this.#$loader.innerHTML = this.#loaderTemplate();
    this.#$video.src = '';
    this.#$audio.src = '';
    this.#show('loader');
  }

  /**
   * @param {string} url
   * @param {string} [filename] - name of the download
   */
  showVideo(url, filename) {
    this.#showMedia(this.#$video, url, filename);
  }

  /**
   * @param {string} url
   * @param {string} [filename] - name of the download
   */
  showAudio(url, filename) {
    this.#showMedia(this.#$audio, url, filename);
  }

  /**
   * @param {string} [message] - what failed (defaults to "Export failed")
   * @param {string} [detail] - why, or what to do next (defaults to "Please try again")
   */
  showError(message, detail) {
    this.#$loader.innerHTML = this.#errorTemplate(message, detail);
  }

  hide() {
    this.#dialog.close();
  }

  destroy() {
    this.#dialog.destroy();
  }

  /** @param {'loader' | 'video' | 'audio'} view - the one part of the body shown */
  #show(view) {
    this.#$loader.hidden = view !== 'loader';
    this.#$video.hidden = view !== 'video';
    this.#$audio.hidden = view !== 'audio';

    // Download and Close only once there is a result
    if (view === 'video' || view === 'audio') {
      this.#dialog.footer.replaceChildren(this.#$actions);
    } else {
      this.#dialog.footer.replaceChildren();
    }

    this.#dialog.open();
  }

  #showMedia($media, url, filename = LABEL.DEFAULT_FILENAME) {
    $media.src = url;
    this.#$downloadBtn.href = url;
    this.#$downloadBtn.download = filename;
    this.#show($media === this.#$video ? 'video' : 'audio');

    $media.load();
    // The browser may block autoplay: the player's controls start it then
    $media.play().catch(() => {});
  }

  #handleClosed() {
    this.#$video.pause();
    this.#$video.src = '';
    this.#$audio.pause();
    this.#$audio.src = '';
    this.#$loader.innerHTML = this.#loaderTemplate();
    this.#onClose?.();
  }

  #queryRefs() {
    const $body = this.#dialog.body;
    this.#$loader = $body.querySelector('[data-ref="loader"]');
    this.#$loader.innerHTML = this.#loaderTemplate();
    this.#$video = $body.querySelector('[data-ref="video"]');
    this.#$audio = $body.querySelector('[data-ref="audio"]');
    this.#$downloadBtn = this.#$actions.querySelector('[data-ref="download"]');
  }

  #bodyTemplate() {
    return `
      <div class="preview-loader" data-ref="loader" hidden></div>
      <video class="preview-video" controls playsinline data-ref="video" hidden></video>
      <audio class="preview-audio" controls data-ref="audio" hidden></audio>
    `;
  }

  #loaderTemplate() {
    return `
      <div class="preview-spinner"></div>
      <div class="preview-loader-text">${LABEL.EXPORTING}</div>
      <div class="preview-loader-subtext">${LABEL.EXPORTING_SUBTEXT}</div>
    `;
  }

  #errorTemplate(message, detail) {
    return `
      ${icon('exclamation-triangle', { className: 'preview-error-icon' })}
      <div class="preview-error-text">${escapeHtml(message || LABEL.EXPORT_FAILED)}</div>
      <div class="preview-error-subtext">${escapeHtml(detail || LABEL.TRY_AGAIN)}</div>
    `;
  }
}
