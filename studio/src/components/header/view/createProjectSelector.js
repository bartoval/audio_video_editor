/** Project selector factory - the project, New project and Delete */
import { createElement } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { WORKSPACE } from '../../../config/ui';
import { icon } from '../../../ui';

export function createProjectSelector($parent) {
  let handlers = {};
  let currentUuid = null;
  let projects = [];

  const $el = createElement('div', {
    className: 'split split--gap-sm',
    html: `
      <select class="select project-select" data-ref="select" aria-label="${LABEL.PROJECT}"></select>
      <button class="button" data-tooltip="${LABEL.NEW_PROJECT}" data-action="add">
        ${icon('plus')}${LABEL.NEW_PROJECT}
      </button>
      <button class="button button--danger-quiet" data-tooltip="${LABEL.DELETE_PROJECT}" data-action="delete">
        ${icon('trash')}${LABEL.DELETE}
      </button>
    `
  });

  $parent.insertBefore($el, $parent.firstChild);

  const $select = $el.querySelector('[data-ref="select"]');
  const $addBtn = $el.querySelector('[data-action="add"]');
  const $deleteBtn = $el.querySelector('[data-action="delete"]');

  const handleSelectChange = event => {
    const uuid = event.target.value;

    if (uuid && uuid !== currentUuid) {
      handlers.onSelect?.(uuid);
    }
  };

  const handleAddClick = event => {
    event.preventDefault();
    handlers.onAdd?.();
  };

  // The presenter asks before deleting: a confirm dialog
  const handleDeleteClick = event => {
    event.preventDefault();
    handlers.onDelete?.(currentUuid);
  };

  $select.addEventListener('change', handleSelectChange);
  $addBtn.addEventListener('click', handleAddClick);
  $deleteBtn.addEventListener('click', handleDeleteClick);

  return {
    el: $el,

    bind(newHandlers) {
      handlers = newHandlers;
    },

    setState(state) {
      if (state.currentUuid !== undefined) {
        currentUuid = state.currentUuid;
      }

      if (state.projects !== undefined) {
        projects = state.projects;
        $select.innerHTML = '';
        state.projects.forEach(({ uuid, title }) => {
          const $option = document.createElement('option');
          $option.value = uuid;
          $option.textContent = title;
          $option.selected = uuid === currentUuid;
          $select.appendChild($option);
        });
      }

      const disabled = state.disabled ?? false;

      $select.disabled = disabled;
      for (const option of $select.options) {
        option.disabled = !projects.find(project => project.uuid === option.value)?.hasLocalState;
      }

      $addBtn.disabled = disabled;
      // The default project cannot be deleted
      const isDefault = currentUuid === WORKSPACE.DEFAULT_UUID;
      $deleteBtn.disabled = disabled || isDefault;
      $deleteBtn.dataset.tooltip = isDefault ? LABEL.DELETE_PROJECT_DEFAULT : LABEL.DELETE_PROJECT;
    },

    destroy() {
      $select.removeEventListener('change', handleSelectChange);
      $addBtn.removeEventListener('click', handleAddClick);
      $deleteBtn.removeEventListener('click', handleDeleteClick);
      $el.remove();
    }
  };
}
