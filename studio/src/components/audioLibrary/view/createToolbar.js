import { createElement } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { icon, setIcon } from '../../../ui';

export function createToolbar($parent) {
  let handlers = {};

  const $el = createElement('div', {
    className: 'library-toolbar stack',
    html: `
      <div class="level">
        <div class="button-group">
          <button class="button button--sm library-import-files" data-tooltip="${LABEL.LIBRARY_IMPORT_FILES}">
            ${icon('file-earmark-music')}
            <span class="library-toolbar__label">${LABEL.LIBRARY_FILES}</span>
          </button>
          <button class="button button--sm library-import-folder" data-tooltip="${LABEL.LIBRARY_IMPORT_FOLDER}">
            ${icon('folder2-open')}
            <span class="library-toolbar__label">${LABEL.LIBRARY_FOLDER}</span>
          </button>
        </div>
        <div class="split split--gap-sm">
          <button class="button button--primary library-add-to-timeline" disabled data-tooltip="${LABEL.LIBRARY_ADD_TO_TIMELINE}">
            ${icon('plus-circle')}${LABEL.LIBRARY_TIMELINE}
          </button>
          <button class="button button--danger-quiet library-delete-selected" disabled data-tooltip="${LABEL.LIBRARY_DELETE}">
            ${icon('trash')}${LABEL.LIBRARY_DELETE}
          </button>
        </div>
      </div>
      <div class="split split--gap-sm">
        <div class="field split__fill">
          ${icon('search')}
          <input type="text" class="input library-search" placeholder="${LABEL.LIBRARY_SEARCH}" aria-label="${LABEL.LIBRARY_SEARCH}">
        </div>
        <select class="select library-sort-field" aria-label="${LABEL.SORT_BY}">
          <option value="name">${LABEL.SORT_NAME}</option>
          <option value="duration">${LABEL.SORT_DURATION}</option>
          <option value="date">${LABEL.SORT_DATE}</option>
        </select>
        <button class="button library-sort-dir" data-tooltip="${LABEL.SORT_DIRECTION}" aria-label="${LABEL.SORT_DIRECTION}">
          ${icon('sort-alpha-down')}
        </button>
      </div>
    `,
    parent: $parent
  });

  const $deleteBtn = $el.querySelector('.library-delete-selected');
  const $addBtn = $el.querySelector('.library-add-to-timeline');
  const $sortDirBtn = $el.querySelector('.library-sort-dir');

  $el
    .querySelector('.library-import-files')
    .addEventListener('click', () => handlers.onImportFiles?.());
  $el
    .querySelector('.library-import-folder')
    .addEventListener('click', () => handlers.onImportFolder?.());
  $deleteBtn.addEventListener('click', () => handlers.onDeleteSelected?.());
  $addBtn.addEventListener('click', () => handlers.onAddToTimeline?.());
  $el
    .querySelector('.library-search')
    .addEventListener('input', event => handlers.onSearch?.(event.target.value));
  $el
    .querySelector('.library-sort-field')
    .addEventListener('change', event => handlers.onSortField?.(event.target.value));
  $sortDirBtn.addEventListener('click', () => handlers.onToggleSortDir?.());

  return {
    el: $el,
    bind(newHandlers) {
      handlers = newHandlers;
    },

    updateState({ selectedCount }) {
      $deleteBtn.disabled = selectedCount === 0;
      $addBtn.disabled = selectedCount === 0;

      const deleteLabel =
        selectedCount > 0 ? `${LABEL.LIBRARY_DELETE} (${selectedCount})` : LABEL.LIBRARY_DELETE;
      $deleteBtn.innerHTML = `${icon('trash')}${deleteLabel}`;

      $addBtn.innerHTML =
        selectedCount > 0
          ? `${icon('plus-circle')}${LABEL.LIBRARY_ADD} (${selectedCount})`
          : `${icon('plus-circle')}${LABEL.LIBRARY_ADD_TO_TIMELINE}`;
    },

    updateSortDir(isDesc) {
      const $icon = $sortDirBtn.querySelector('i');
      setIcon($icon, isDesc ? 'sort-down' : 'sort-up');
      const direction = isDesc ? LABEL.SORT_DESCENDING : LABEL.SORT_ASCENDING;
      $sortDirBtn.dataset.tooltip = direction;
      $sortDirBtn.setAttribute('aria-label', direction);
    }
  };
}
