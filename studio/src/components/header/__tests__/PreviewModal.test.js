import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import PreviewModal from '../PreviewModal';
import { LABEL } from '../../../config/constants';

describe('PreviewModal error state', () => {
  let modal;

  beforeEach(() => {
    document.body.innerHTML = '';
    modal = new PreviewModal();
    modal.showLoading();
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  const text = selector => document.querySelector(selector)?.textContent;

  it('falls back to a generic message when there is no detail', () => {
    modal.showError();

    expect(text('.preview-error-text')).toBe(LABEL.EXPORT_FAILED);
    expect(text('.preview-error-subtext')).toBe(LABEL.TRY_AGAIN);
  });

  it('shows why the export failed, so the user knows what to do', () => {
    modal.showError(LABEL.EXPORT_FAILED, 'The video file is not on this device.');

    expect(text('.preview-error-text')).toBe(LABEL.EXPORT_FAILED);
    expect(text('.preview-error-subtext')).toBe('The video file is not on this device.');
  });

  it('escapes the detail, which can come from any error', () => {
    modal.showError(LABEL.EXPORT_FAILED, '<img src=x onerror=alert(1)>');

    expect(document.querySelector('.preview-error-subtext img')).toBeNull();
    expect(text('.preview-error-subtext')).toBe('<img src=x onerror=alert(1)>');
  });
});

describe('PreviewModal result', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  afterEach(() => {
    document.body.innerHTML = '';
  });

  it('plays the exported mix and downloads it under its file name', () => {
    const modal = new PreviewModal();
    modal.showLoading();
    modal.showAudio('blob:mix', 'export.wav');

    const $download = document.querySelector('[data-ref="download"]');
    expect(document.querySelector('.preview-audio').hidden).toBe(false);
    expect(document.querySelector('.preview-loader').hidden).toBe(true);
    expect($download.getAttribute('href')).toBe('blob:mix');
    expect($download.download).toBe('export.wav');
  });

  it('names a video download with the default file name when none is given', () => {
    const modal = new PreviewModal();
    modal.showVideo('blob:video');

    expect(document.querySelector('.preview-video').hidden).toBe(false);
    expect(document.querySelector('[data-ref="download"]').download).toBe(LABEL.DEFAULT_FILENAME);
  });
});
