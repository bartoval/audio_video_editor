// @ts-check
/** Storage details view - how full this device is, what takes the space, and how to free it */
import { createElement, escapeHtml, formatBytes } from '../../../lib';
import { LABEL } from '../../../config/constants';

/**
 * @typedef {import('../../../services/local/Storage').StorageBreakdown} StorageBreakdown
 * @typedef {{ usage: number, quota: number, persisted: boolean, sizes?: StorageBreakdown }} StorageDetails
 */

/** Kinds of data, in the order shown */
const KINDS = [
  { kind: 'audio', label: LABEL.STORAGE_AUDIO, hint: LABEL.STORAGE_AUDIO_HINT },
  { kind: 'video', label: LABEL.STORAGE_VIDEO, hint: LABEL.STORAGE_VIDEO_HINT },
  { kind: 'renders', label: LABEL.STORAGE_RENDERS, hint: LABEL.STORAGE_RENDERS_HINT },
  { kind: 'waveforms', label: LABEL.STORAGE_WAVEFORMS, hint: LABEL.STORAGE_WAVEFORMS_HINT },
  { kind: 'thumbnails', label: LABEL.STORAGE_THUMBNAILS, hint: LABEL.STORAGE_THUMBNAILS_HINT },
  { kind: 'exports', label: LABEL.STORAGE_EXPORT, hint: LABEL.STORAGE_EXPORT_HINT }
];

/**
 * @param {{ onCleanup: () => void, onManage: () => void }} callbacks
 */
export function createStorageDetails({ onCleanup, onManage }) {
  const el = createElement('div', {
    className: 'storage-details',
    html: `
      <h3 class="statusbar-popover__title">${LABEL.STORAGE_DETAILS}</h3>
      <p class="storage-details__summary" data-ref="summary"></p>
      <progress class="progress storage-details__meter" data-ref="meter"></progress>
      <dl class="storage-details__list" data-ref="list"></dl>
      <p class="storage-details__note" data-ref="note"></p>
      <div class="storage-details__actions split split--gap-sm">
        <button type="button" class="button button--ghost button--sm" data-action="cleanup">${LABEL.STORAGE_CLEANUP}</button>
        <button type="button" class="button button--primary button--sm" data-action="manage">${LABEL.STORAGE_MANAGE}</button>
      </div>
    `
  });
  const $summary = /** @type {HTMLElement} */ (el.querySelector('[data-ref="summary"]'));
  const $meter = /** @type {HTMLProgressElement} */ (el.querySelector('[data-ref="meter"]'));
  const $list = /** @type {HTMLElement} */ (el.querySelector('[data-ref="list"]'));
  const $note = /** @type {HTMLElement} */ (el.querySelector('[data-ref="note"]'));

  el.addEventListener('click', event => {
    const $button = /** @type {HTMLElement} */ (event.target).closest('[data-action]');
    if (!($button instanceof HTMLButtonElement)) return;
    if ($button.dataset.action === 'cleanup') onCleanup();
    if ($button.dataset.action === 'manage') onManage();
  });

  return {
    el,

    /** @param {StorageDetails} details */
    setState({ usage, quota, persisted, sizes }) {
      $summary.textContent = quota
        ? `${formatBytes(usage) || '0 B'} ${LABEL.STORAGE_USED_OF} ${formatBytes(quota)}`
        : `${formatBytes(usage) || '0 B'} ${LABEL.STORAGE_USED}`;
      // Without a quota there is nothing to fill: the meter would only look busy
      $meter.hidden = !quota;
      $meter.max = quota || 1;
      $meter.value = Math.min(usage, quota || 0);
      $note.textContent = `${persisted ? LABEL.STORAGE_PERSISTED : LABEL.STORAGE_NOT_PERSISTED} ${LABEL.STORAGE_HOW_TO_FREE}`;
      $list.innerHTML = KINDS.map(({ kind, label, hint }) => {
        const size = sizes?.[kind];
        const value = size === undefined ? LABEL.STORAGE_MEASURING : formatBytes(size) || '0 B';

        return `
          <div class="storage-details__row">
            <dt>${escapeHtml(label)}<small>${escapeHtml(hint)}</small></dt>
            <dd><span>${value}</span></dd>
          </div>`;
      }).join('');
    }
  };
}
