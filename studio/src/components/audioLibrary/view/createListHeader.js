import { createElement } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { CSS_CLASS } from '../../../config/ui';

export function createListHeader($parent) {
  let handlers = {};

  const $el = createElement('div', {
    className: 'library-list-header level',
    html: `
      <span class="library-list-header__count">
        <span class="library-count">0 ${LABEL.LIBRARY_TRACKS}</span>
        <span class="library-selected-count"></span>
      </span>
      <button class="button button--sm library-select-all">${LABEL.LIBRARY_SELECT_ALL}</button>
    `,
    parent: $parent
  });

  const $count = $el.querySelector('.library-count');
  const $selectedCount = $el.querySelector('.library-selected-count');
  const $selectAll = $el.querySelector('.library-select-all');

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
      $count.textContent = `${count} ${count === 1 ? LABEL.LIBRARY_TRACK : LABEL.LIBRARY_TRACKS}`;
      $selectedCount.textContent =
        selectedCount > 0 ? `(${selectedCount} ${LABEL.LIBRARY_SELECTED})` : '';
      $selectAll.textContent = allSelected ? LABEL.LIBRARY_DESELECT_ALL : LABEL.LIBRARY_SELECT_ALL;
    }
  };
}
