/** Project selector factory - the project, New project and the project's menu (Delete) */
import { createElement } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { WORKSPACE } from '../../../config/ui';
import { createMenu, icon } from '../../../ui';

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
      <button class="button button--icon" data-tooltip="${LABEL.PROJECT_OPTIONS}" aria-label="${LABEL.PROJECT_OPTIONS}" aria-haspopup="menu" data-action="menu">
        ${icon('three-dots')}
      </button>
    `
  });

  $parent.insertBefore($el, $parent.firstChild);

  const $select = $el.querySelector('[data-ref="select"]');
  const $addBtn = $el.querySelector('[data-action="add"]');
  const $menuBtn = $el.querySelector('[data-action="menu"]');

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

  // Delete lives in the project's menu, not beside it (ADR 018); the presenter asks before deleting
  const menu = createMenu({
    anchor: $menuBtn,
    label: LABEL.PROJECT_OPTIONS,
    items: () => {
      // The default project cannot be deleted
      const isDefault = currentUuid === WORKSPACE.DEFAULT_UUID;

      return [
        {
          id: 'delete',
          label: LABEL.DELETE_PROJECT,
          icon: 'trash',
          danger: true,
          disabled: isDefault,
          tooltip: isDefault ? LABEL.DELETE_PROJECT_DEFAULT : undefined
        }
      ];
    },
    onSelect: () => handlers.onDelete?.(currentUuid)
  });

  $select.addEventListener('change', handleSelectChange);
  $addBtn.addEventListener('click', handleAddClick);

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
      $menuBtn.disabled = disabled;
    },

    destroy() {
      $select.removeEventListener('change', handleSelectChange);
      $addBtn.removeEventListener('click', handleAddClick);
      menu.destroy();
      $el.remove();
    }
  };
}
