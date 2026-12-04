import { describe, it, expect, vi, afterEach } from 'vitest';
import { createProjectSelector } from '../view/createProjectSelector';
import { LABEL } from '../../../config/constants';
import { WORKSPACE } from '../../../config/ui';

describe('createProjectSelector', () => {
  let selector;
  const projects = [
    { uuid: WORKSPACE.DEFAULT_UUID, title: 'Default', hasLocalState: true },
    { uuid: 'song', title: 'Song', hasLocalState: true }
  ];

  const open = currentUuid => {
    const $parent = document.createElement('div');
    document.body.append($parent);
    selector = createProjectSelector($parent);
    const onDelete = vi.fn();
    selector.bind({ onDelete, onAdd: vi.fn(), onSelect: vi.fn() });
    selector.setState({ currentUuid, projects });
    return { $parent, onDelete };
  };

  afterEach(() => {
    selector?.destroy();
    document.body.innerHTML = '';
  });

  const openMenu = $parent => {
    $parent.querySelector('[data-action="menu"]').click();
    return document.querySelector('[role="menuitem"][data-id="delete"]');
  };

  it('offers New project, and Delete only in the project menu', () => {
    const { $parent, onDelete } = open('song');

    expect($parent.querySelector('[data-action="add"]').textContent).toContain(LABEL.NEW_PROJECT);
    expect($parent.textContent).not.toContain(LABEL.DELETE);

    const $delete = openMenu($parent);
    expect($delete.textContent).toContain(LABEL.DELETE_PROJECT);
    expect($delete.disabled).toBe(false);

    $delete.click();
    expect(onDelete).toHaveBeenCalledWith('song');
  });

  it('does not delete the default project', () => {
    const { $parent, onDelete } = open(WORKSPACE.DEFAULT_UUID);
    const $delete = openMenu($parent);

    expect($delete.disabled).toBe(true);
    expect($delete.dataset.tooltip).toBe(LABEL.DELETE_PROJECT_DEFAULT);
    $delete.click();
    expect(onDelete).not.toHaveBeenCalled();
  });
});
