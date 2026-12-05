import { createElement } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { CSS_CLASS } from '../../../config/ui';
import { icon } from '../../../ui';

/**
 * One row, a raised pill: the list's count, then what to do with the selection (add it to the
 * timeline, delete it) and Select All; with a selection, the count says how many of how many. Always there, usable once something is selected, so
 * nothing shifts; each button's full name is in its tooltip.
 * @param {HTMLElement} $parent
 */
export function createListHeader($parent) {
  let handlers = {};

  const $el = createElement('div', {
    className: 'library-list-header surface surface--raised split split--gap-sm',
    html: `
      <span class="library-list-header__count library-count split__fill">0 ${LABEL.LIBRARY_TRACKS}</span>
      <button type="button" class="button button--sm button--primary library-add-to-timeline" data-tooltip="${LABEL.LIBRARY_ADD_TO_TIMELINE}" disabled>
        ${icon('plus-circle')}${LABEL.LIBRARY_ADD}
      </button>
      <button type="button" class="button button--sm button--danger-quiet library-delete-selected" data-tooltip="${LABEL.LIBRARY_DELETE_SELECTED}" disabled>
        ${icon('trash')}${LABEL.LIBRARY_DELETE}
      </button>
      <button type="button" class="button button--sm library-select-all" aria-pressed="false">${LABEL.LIBRARY_SELECT_ALL}</button>
    `,
    parent: $parent
  });

  const $count = $el.querySelector('.library-count');
  const $add = /** @type {HTMLButtonElement} */ ($el.querySelector('.library-add-to-timeline'));
  const $delete = /** @type {HTMLButtonElement} */ ($el.querySelector('.library-delete-selected'));
  const $selectAll = /** @type {HTMLButtonElement} */ ($el.querySelector('.library-select-all'));

  $add.addEventListener('click', () => handlers.onAddToTimeline?.());
  $delete.addEventListener('click', () => handlers.onDeleteSelected?.());
  $selectAll.addEventListener('click', () => handlers.onSelectAll?.());

  return {
    el: $el,
    bind(newHandlers) {
      handlers = newHandlers;
    },
    show() {
      $el.classList.remove(CSS_CLASS.HIDE);
    },
    hide() {
      $el.classList.add(CSS_CLASS.HIDE);
    },
    updateState({ count, selectedCount, allSelected }) {
      // A selection says how many of how many, else how many there are
      $count.textContent =
        selectedCount > 0
          ? LABEL.LIBRARY_SELECTED(selectedCount, count)
          : `${count} ${count === 1 ? LABEL.LIBRARY_TRACK : LABEL.LIBRARY_TRACKS}`;
      $count.classList.toggle('is-active', selectedCount > 0);
      $add.disabled = selectedCount === 0;
      $delete.disabled = selectedCount === 0;
      // Pressed while all are selected: pressing it again selects none
      $selectAll.setAttribute('aria-pressed', String(allSelected));
      $selectAll.textContent = allSelected ? LABEL.LIBRARY_DESELECT_ALL : LABEL.LIBRARY_SELECT_ALL;
    }
  };
}
