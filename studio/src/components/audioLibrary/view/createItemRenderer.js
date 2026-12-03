import { buildMetaString, escapeHtml } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { CSS_CLASS } from '../../../config/ui';
import { ContextMenu } from '../../common/ContextMenu';
import { createWaveform, icon } from '../../../ui';

const DOWNLOADS = [
  { id: 'original', label: 'Download original', icon: 'download' },
  { id: 'wav', label: LABEL.DOWNLOAD_WAV, icon: 'file-earmark-music' }
];
const SEPARATE = { id: 'stems', label: LABEL.SEPARATE_STEMS, icon: 'music-note-list' };
const CANCEL_SEPARATION = { id: 'cancel-stems', label: LABEL.CANCEL_STEMS, icon: 'x-lg' };

/**
 * The downloads, then the stems: none for a stem, and a stop while they are being separated
 * @param {{ isStem: boolean, separating: boolean }} state
 */
const menuItems = ({ isStem, separating }) => {
  if (isStem) return DOWNLOADS;

  return [...DOWNLOADS, { type: 'divider' }, separating ? CANCEL_SEPARATION : SEPARATE];
};

/**
 * Show how far the stems of an item are, under its name
 * @param {HTMLElement} $item - a library item
 * @param {number | null} progress - 0 to 1, or null when none are being separated
 */
export function setStemsProgress($item, progress) {
  const $progress = $item.querySelector('.library-item-progress');
  if (!$progress) return;

  $progress.hidden = progress === null;
  // The bar takes the place of the meta row: the item keeps its height in the virtual list
  $item.classList.toggle('is-separating', progress !== null);
  if (progress === null) return;

  $progress.querySelector('progress').value = progress;
  $progress.querySelector('[data-ref="value"]').textContent = `${Math.round(progress * 100)}%`;
}

/**
 * Library rows: `render` makes one, with a mini waveform of its file; `release` lets go of what
 * a row holds once the list drops it
 * @param {Record<string, Function>} handlers - onGetWaveformSource(id) gives the file's
 *   waveform source, or null when its peaks are not stored
 */
export function createItemRenderer(handlers) {
  /** @type {WeakMap<HTMLElement, ReturnType<typeof createWaveform>>} */
  const waveforms = new WeakMap();

  /** @param {HTMLElement} $li */
  const release = $li => {
    waveforms.get($li)?.destroy();
    waveforms.delete($li);
  };

  const render = function renderItem(data, index, isSelected) {
    const { id, name, duration, durationFormatted } = data;
    const safeName = escapeHtml(name);
    const metaString = escapeHtml(buildMetaString(data));
    const durationSec = duration / 1000 || 0;

    const $li = document.createElement('li');
    $li.className = `library-item draggable${isSelected ? ' selected' : ''}`;
    $li.dataset.id = id;
    $li.dataset.index = index;
    $li.draggable = true;

    $li.innerHTML = `
      <div class="library-item-inner">
        ${icon('grip-vertical', { className: 'drag-handle', attrs: { 'data-tooltip': LABEL.LIBRARY_DRAG } })}
        <button class="button audio-play" data-id="${id}" data-tooltip="${LABEL.LIBRARY_PLAY}" aria-label="${LABEL.LIBRARY_PLAY} ${safeName}">
          ${icon('play-fill')}
        </button>
        <div class="library-title-col">
          <span class="library-track-name" data-tooltip="${safeName}">${safeName}</span>
          <div class="library-meta-row">
            <small class="library-meta-text" data-tooltip="${metaString}">${metaString}</small>
            <button class="button audio-info" data-tooltip="${LABEL.LIBRARY_INFO}" aria-label="${LABEL.LIBRARY_INFO}">
              ${icon('info-circle')}
            </button>
          </div>
          <div class="library-item-progress" role="status" hidden>
            <progress class="progress progress--sm" max="1" value="0"></progress>
            <small><span class="visually-hidden">${LABEL.STEMS_RUNNING}</span> <span data-ref="value">0%</span></small>
          </div>
        </div>
        <div class="library-wave-col"></div>
        <div class="library-time-col">${durationFormatted || '00:00'}</div>
        <div class="library-actions-col">
          <button class="button audio-menu" data-id="${id}" data-tooltip="${LABEL.MORE_OPTIONS}" aria-label="${LABEL.MORE_OPTIONS}">
            ${icon('three-dots')}
          </button>
          <button class="button audio-delete" data-id="${id}" data-tooltip="${LABEL.LIBRARY_DELETE}" aria-label="${LABEL.LIBRARY_DELETE}">
            ${icon('trash')}
          </button>
        </div>
      </div>
    `;

    setStemsProgress($li, handlers.onGetStemsProgress?.(id) ?? null);

    // The whole file at a glance: drawn from its stored peaks, nothing while there are none
    const waveform = createWaveform({ className: 'library-item__waveform' });
    $li.querySelector('.library-wave-col').append(waveform.el);
    waveforms.set($li, waveform);
    Promise.resolve(handlers.onGetWaveformSource?.(id)).then(source => {
      if (source && waveforms.get($li) === waveform) waveform.setSource(source);
    });

    $li.addEventListener('dragstart', event => {
      event.dataTransfer.effectAllowed = 'copy';

      const selectedTracks = handlers.onGetSelectedTracks?.() || [];
      const tracksToAdd =
        selectedTracks.length > 0 ? selectedTracks : [{ id, label: name, duration: durationSec }];

      event.dataTransfer.setData('text/plain', JSON.stringify(tracksToAdd));
      $li.classList.add(CSS_CLASS.DRAGGING);
      handlers.onDragStart?.();
    });

    $li.addEventListener('dragend', () => {
      $li.classList.remove(CSS_CLASS.DRAGGING);
      handlers.onDragEnd?.();
    });

    $li.addEventListener('click', event => {
      const tag = event.target.tagName;
      if (tag === 'BUTTON' || tag === 'I' || tag === 'svg' || tag === 'path') {
        return;
      }
      handlers.onItemClick?.(data);
    });

    $li.querySelector('.audio-play').addEventListener('click', event => {
      event.stopPropagation();
      handlers.onPlay?.(data);
    });

    $li.querySelector('.audio-info').addEventListener('click', event => {
      event.stopPropagation();
      handlers.onInfo?.(data);
    });

    $li.querySelector('.audio-menu').addEventListener('click', event => {
      event.stopPropagation();
      const $btn = event.currentTarget;
      const menu = new ContextMenu(
        menuItems({
          isStem: Boolean(data.stem),
          separating: handlers.onGetStemsProgress?.(id) != null
        })
      );

      menu.show($btn, formatId => handlers.onDownload?.(data, formatId));
    });

    $li.querySelector('.audio-delete').addEventListener('click', event => {
      event.stopPropagation();
      handlers.onDeleteSelected?.([id], name);
    });

    return $li;
  };

  return { render, release };
}
