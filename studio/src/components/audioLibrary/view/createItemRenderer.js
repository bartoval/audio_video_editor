import { buildMetaString, escapeHtml, toMegabytes } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { CSS_CLASS } from '../../../config/ui';
import { createMenu, createSpectrumBars, disclosureChevron, icon, setIcon } from '../../../ui';

const DOWNLOADS = [
  { id: 'original', label: LABEL.DOWNLOAD_ORIGINAL, icon: 'download' },
  { id: 'wav', label: LABEL.DOWNLOAD_WAV, icon: 'file-earmark-music' }
];
// Delete lives in the item's menu, not as a button beside it (ADR 018)
const DELETE = { id: 'delete', label: LABEL.LIBRARY_DELETE, icon: 'trash', danger: true };

/** The downloads, then Delete: of this file only (the selected ones go from the list header) */
const MENU_ITEMS = [...DOWNLOADS, { type: 'divider' }, DELETE];

/**
 * A song's stems control, beside its menu: Stems separates them; once made, it opens and closes
 * them under the song (ui/disclosure). While they are made, the progress shows under the name.
 * @param {number} count - stems the song has
 * @param {boolean} open
 * @param {boolean} busy - a separation is starting or running: Stems is off, one at a time
 */
const stemsControl = (count, open, busy) =>
  count > 0
    ? `<button type="button" class="button button--sm button--flat library-stems is-made" data-ref="stems" aria-expanded="${open}">${disclosureChevron()}${LABEL.LIBRARY_STEMS_COUNT(count)}</button>`
    : `<button type="button" class="button button--sm button--flat library-stems" data-ref="stems" data-tooltip="${LABEL.SEPARATE_STEMS}"${busy ? ' disabled' : ''}>${icon('music-note-list', { className: 'library-stems__icon' })}${LABEL.LIBRARY_STEMS}</button>`;

/**
 * @typedef {{ progress: number, download?: { received: number, total: number } }} StemsJob
 *   progress: of the separation, 0 to 1; download: the model's bytes, while it downloads first
 */

/**
 * Show how far the stems of an item are, under its name: the model's download the first time
 * (megabytes), then the separation (percent)
 * @param {HTMLElement} $item - a library item
 * @param {StemsJob | null} job - null when none are being separated
 */
export function setStemsProgress($item, job) {
  const $progress = /** @type {HTMLElement | null} */ (
    $item.querySelector('.library-item-progress')
  );
  if (!$progress) return;

  $progress.hidden = job === null;
  // The bar takes the place of the meta row: the item keeps its height in the virtual list
  $item.classList.toggle('is-separating', job !== null);
  if (job === null) return;

  const { progress, download } = job;
  const phase = download ? LABEL.STEMS_DOWNLOADING : LABEL.STEMS_RUNNING;
  const value = download
    ? LABEL.STEMS_DOWNLOADED(toMegabytes(download.received), toMegabytes(download.total))
    : `${Math.round(progress * 100)}%`;
  setIcon(
    $progress.querySelector('[data-ref="phase-icon"]'),
    download ? 'download' : 'music-note-list',
    {
      size: 'sm'
    }
  );
  $progress.querySelector('progress').value = download
    ? download.received / download.total
    : progress;
  $progress.querySelector('[data-ref="phase"]').textContent = phase;
  $progress.querySelector('[data-ref="value"]').textContent = value;
  $progress.dataset.tooltip = `${phase}: ${value}`;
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
    // Under its song a stem needs only its own name ("Drums"); the whole one stays in the tooltip
    const shownName = data.underSong ? (LABEL.STEM_NAMES[data.stem] ?? safeName) : safeName;
    const metaString = escapeHtml(buildMetaString(data));
    const durationSec = duration / 1000 || 0;

    const $li = document.createElement('li');
    // A stem is never separated again; under its song it is set in, with a dot in its hue
    const isStem = Boolean(data.stem);
    const stemCount = isStem ? 0 : (handlers.onGetStemCount?.(id) ?? 0);
    $li.className = `library-item draggable${isSelected ? ' selected' : ''}${data.underSong ? ' library-item--stem' : ''}`;
    if (isStem) $li.dataset.stem = data.stem;
    $li.dataset.id = id;
    $li.dataset.index = index;
    $li.draggable = true;

    $li.innerHTML = `
      <div class="library-item-inner">
        ${icon('grip-vertical', { className: 'drag-handle', attrs: { 'data-tooltip': LABEL.LIBRARY_DRAG } })}
        ${
          // A song made into stems counts as gone: its row only heads them, nothing to play
          stemCount > 0
            ? '<span aria-hidden="true"></span>'
            : `<button class="button audio-play" data-id="${id}" data-tooltip="${LABEL.LIBRARY_PLAY}" aria-label="${LABEL.LIBRARY_PLAY} ${safeName}">
          ${icon('play-fill')}
        </button>`
        }
        <div class="library-title-col">
          <span class="library-track-name" data-tooltip="${safeName}">${shownName}</span>
          ${
            // Under its song a stem has the song's format and length: no need to say them again
            data.underSong
              ? ''
              : `<div class="library-meta-row">
            <small class="library-meta-text" data-tooltip="${metaString}">${metaString}</small>
            <button class="button audio-info" data-tooltip="${LABEL.LIBRARY_INFO}" aria-label="${LABEL.LIBRARY_INFO}">
              ${icon('info-circle')}
            </button>
          </div>`
          }
          <div class="library-item-progress" role="status" hidden>
            ${icon('music-note-list', { size: 'sm', attrs: { 'data-ref': 'phase-icon' } })}
            <progress class="progress progress--sm" max="1" value="0"></progress>
            <small><span class="visually-hidden" data-ref="phase">${LABEL.STEMS_RUNNING}</span> <span data-ref="value">0%</span></small>
            <button type="button" class="button button--ghost button--icon button--sm" data-ref="cancelStems" data-tooltip="${LABEL.CANCEL_STEMS}" aria-label="${LABEL.CANCEL_STEMS}">
              ${icon('x-lg', { size: 'sm' })}
            </button>
          </div>
        </div>
        <div class="library-wave-col"></div>
        <div class="library-time-col">${data.underSong ? '' : durationFormatted || '00:00'}</div>
        <div class="library-actions-col">
          ${isStem ? '' : stemsControl(stemCount, handlers.onAreStemsOpen?.(id) ?? false, handlers.onIsStemsBusy?.() ?? false)}
          ${
            // A song with stems goes with them (select it, then Delete): no menu of its own
            stemCount > 0
              ? '<span class="library-menu-slot" aria-hidden="true"></span>'
              : `<button class="button audio-menu" data-id="${id}" data-tooltip="${LABEL.MORE_OPTIONS}" aria-label="${LABEL.MORE_OPTIONS}">
            ${icon('three-dots')}
          </button>`
          }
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
      // A song made into stems brings its stems, never itself
      const tracksToAdd =
        selectedTracks.length > 0
          ? selectedTracks
          : stemCount > 0
            ? (handlers.onGetStemTracks?.(id) ?? [])
            : [{ id, label: name, duration: durationSec }];

      event.dataTransfer.setData('text/plain', JSON.stringify(tracksToAdd));
      $li.classList.add(CSS_CLASS.DRAGGING);
      handlers.onDragStart?.();
    });

    $li.addEventListener('dragend', () => {
      $li.classList.remove(CSS_CLASS.DRAGGING);
      handlers.onDragEnd?.();
    });

    $li.addEventListener('click', event => {
      // A button, or the actions' column (where a disabled button's click lands), never selects
      if (/** @type {Element} */ (event.target).closest('button, .library-actions-col')) return;
      handlers.onItemClick?.(data);
    });

    $li.querySelector('.audio-play')?.addEventListener('click', event => {
      event.stopPropagation();
      handlers.onPlay?.(data);
    });

    $li.querySelector('.audio-info')?.addEventListener('click', event => {
      event.stopPropagation();
      handlers.onInfo?.(data);
    });

    // Separate the stems, or show and hide them once made
    $li.querySelector('[data-ref="stems"]')?.addEventListener('click', event => {
      event.stopPropagation();
      if ((handlers.onGetStemCount?.(id) ?? 0) > 0) handlers.onToggleStems?.(id);
      else handlers.onSeparateStems?.(data);
    });
    $li.querySelector('[data-ref="cancelStems"]').addEventListener('click', event => {
      event.stopPropagation();
      handlers.onCancelStems?.(id);
    });

    const $menuButton = /** @type {HTMLButtonElement | null} */ ($li.querySelector('.audio-menu'));
    if (!$menuButton) return $li;
    // The button opens its menu; the row behind it stays as it is
    $menuButton.addEventListener('click', event => event.stopPropagation());
    menus.set(
      $li,
      createMenu({
        anchor: $menuButton,
        label: LABEL.MORE_OPTIONS,
        items: () => MENU_ITEMS,
        onSelect: itemId => {
          if (itemId === DELETE.id) handlers.onDeleteItem?.(id, name);
          else handlers.onDownload?.(data, itemId);
        }
      })
    );

    return $li;
  };

  return { render, release, play, rest };
}
