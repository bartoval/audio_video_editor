/** Project selector factory - the project, its options menu (Delete) and New project */
import { createElement } from '../../../lib';
import { ContextMenu } from '../../common/ContextMenu';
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
      <select class="select project-select" data-ref="select" aria-label="Project"></select>
      <button class="button button--icon button--ghost" data-tooltip="${LABEL.PROJECT_OPTIONS}" aria-label="${LABEL.PROJECT_OPTIONS}" aria-haspopup="menu" data-action="options">
        ${icon('three-dots')}
      </button>
      <button class="button" data-tooltip="${LABEL.NEW_PROJECT}" data-action="add">
        ${icon('plus')}${LABEL.NEW_PROJECT}
      </button>
    `
  });

  $parent.insertBefore($el, $parent.firstChild);

  const $select = $el.querySelector('[data-ref="select"]');
  const $addBtn = $el.querySelector('[data-action="add"]');
  // Deleting a project is the most destructive action here: kept behind a menu
  const $optionsBtn = $el.querySelector('[data-action="options"]');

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

  const handleOptionsClick = event => {
    event.preventDefault();
    const isDefault = currentUuid === WORKSPACE.DEFAULT_UUID;
    const menu = new ContextMenu([
      {
        id: 'delete',
        label: isDefault ? LABEL.DELETE_PROJECT_DEFAULT : LABEL.DELETE_PROJECT,
        icon: 'trash',
        danger: true,
        disabled: isDefault
      }
    ]);

    menu.show($optionsBtn, id => {
      if (id === 'delete' && !isDefault) handlers.onDelete?.(currentUuid);
    });
  };

  $select.addEventListener('change', handleSelectChange);
  $addBtn.addEventListener('click', handleAddClick);
  $optionsBtn.addEventListener('click', handleOptionsClick);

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
      $optionsBtn.disabled = disabled;
    },

    destroy() {
      $select.removeEventListener('change', handleSelectChange);
      $addBtn.removeEventListener('click', handleAddClick);
      $optionsBtn.removeEventListener('click', handleOptionsClick);
      $el.remove();
    }
  };
}
