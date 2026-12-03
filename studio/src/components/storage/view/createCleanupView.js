// @ts-check
/** Cleanup view - what a quick cleanup frees, and whether unused audio goes too */
import { createElement, escapeHtml, formatBytes } from '../../../lib';
import { LABEL } from '../../../config/constants';

/**
 * @typedef {import('../../../services/local/StorageUsage').StoredFile} StoredFile
 */

const bytes = (/** @type {number} */ size) => formatBytes(size) || '0 B';

/**
 * @param {{ caches: number, unused: StoredFile[] }} sizes - bytes of the caches, and the audio
 *   files no clip uses
 */
export function createCleanupView({ caches, unused }) {
  const unusedBytes = unused.reduce((sum, file) => sum + file.size, 0);
  const el = createElement('div', {
    className: 'storage-cleanup',
    html: `
      <div class="storage-cleanup__row">
        <span>${LABEL.STORAGE_CLEANUP_CACHES}</span>
        <strong>${bytes(caches)}</strong>
      </div>
      ${
        unused.length
          ? `<label class="storage-cleanup__row storage-cleanup__option">
              <input type="checkbox" class="switch" data-ref="audio">
              <span>
                ${LABEL.STORAGE_CLEANUP_AUDIO} (${unused.length})
                <small>${unused.map(file => escapeHtml(file.name)).join(', ')}. ${LABEL.STORAGE_CLEANUP_AUDIO_HINT}</small>
              </span>
              <strong>${bytes(unusedBytes)}</strong>
            </label>`
          : ''
      }
    `
  });
  const $audio = /** @type {HTMLInputElement | null} */ (el.querySelector('[data-ref="audio"]'));

  return {
    el,
    /** Whether the user chose to delete the unused audio too */
    includesAudio: () => Boolean($audio?.checked)
  };
}
