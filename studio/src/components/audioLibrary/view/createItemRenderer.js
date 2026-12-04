import { buildMetaString, escapeHtml } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { CSS_CLASS } from '../../../config/ui';
import { createMenu, createSpectrumBars, icon } from '../../../ui';

const DOWNLOADS = [
  { id: 'original', label: LABEL.DOWNLOAD_ORIGINAL, icon: 'download' },
  { id: 'wav', label: LABEL.DOWNLOAD_WAV, icon: 'file-earmark-music' }
];
const SEPARATE = { id: 'stems', label: LABEL.SEPARATE_STEMS, icon: 'music-note-list' };
const CANCEL_SEPARATION = { id: 'cancel-stems', label: LABEL.CANCEL_STEMS, icon: 'x-lg' };
// Delete lives in the item's menu, not as a button beside it (ADR 018)
const DELETE = { id: 'delete', label: LABEL.LIBRARY_DELETE, icon: 'trash', danger: true };
const DELETE_SELECTED = 'delete-selected';

/**
 * The downloads, then the stems (none for a stem, and a stop while they are being separated),
 * then Delete: of every selected file when the item is one of several selected
 * @param {{ isStem: boolean, separating: boolean, selectedCount: number }} state
 */
const menuItems = ({ isStem, separating, selectedCount }) => {
  const stems = isStem ? [] : [{ type: 'divider' }, separating ? CANCEL_SEPARATION : SEPARATE];
  const remove =
    selectedCount > 1
      ? {
          ...DELETE,
          id: DELETE_SELECTED,
          label: LABEL.LIBRARY_DELETE_SELECTED.replace('{count}', String(selectedCount))
        }
      : DELETE;

  return [...DOWNLOADS, ...stems, { type: 'divider' }, remove];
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
 * Library rows: `render` makes one, with frequency bars that rest until its file plays;
 * `release` lets go of what a row holds once the list drops it; `play` and `rest` move the bars
 * @param {Record<string, Function>} handlers
 */
export function createItemRenderer(handlers) {
  /** @type {WeakMap<Element, ReturnType<typeof createSpectrumBars>>} */
  const bars = new WeakMap();
  /** @type {WeakMap<Element, ReturnType<typeof createMenu>>} */
  const menus = new WeakMap();

  /** @param {Element} $li */
  const release = $li => {
    bars.get($li)?.destroy();
    bars.delete($li);
    menus.get($li)?.destroy();
    menus.delete($li);
  };

  /**
   * The row's bars follow the file playing
   * @param {Element} $li
   * @param {import('../../../ui/spectrum/SpectrumBars').SpectrumSource} spectrum
   */
  const play = ($li, spectrum) => bars.get($li)?.start(spectrum);

  /** @param {Element} $li */
  const rest = $li => bars.get($li)?.stop();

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
        </div>
      </div>
    `;

    setStemsProgress($li, handlers.onGetStemsProgress?.(id) ?? null);

    const rowBars = createSpectrumBars();
    $li.querySelector('.library-wave-col').append(rowBars.el);
    bars.set($li, rowBars);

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

    const $menuButton = /** @type {HTMLButtonElement} */ ($li.querySelector('.audio-menu'));
    // The button opens its menu; the row behind it stays as it is
    $menuButton.addEventListener('click', event => event.stopPropagation());
    menus.set(
      $li,
      createMenu({
        anchor: $menuButton,
        label: LABEL.MORE_OPTIONS,
        items: () => {
          const selected = handlers.onGetSelectedTracks?.() ?? [];

          return menuItems({
            isStem: Boolean(data.stem),
            separating: handlers.onGetStemsProgress?.(id) != null,
            selectedCount: selected.some(track => track.id === id) ? selected.length : 0
          });
        },
        onSelect: itemId => {
          if (itemId === DELETE.id) handlers.onDeleteSelected?.([id], name);
          else if (itemId === DELETE_SELECTED) handlers.onDeleteSelected?.();
          else handlers.onDownload?.(data, itemId);
        }
      })
    );

    return $li;
  };

  return { render, release, play, rest };
}
