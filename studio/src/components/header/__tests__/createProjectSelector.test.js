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
  const menuItems = () => [...document.querySelectorAll('[role="menuitem"]')];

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

  it('offers New project, and keeps Delete behind the options menu', () => {
    const { $parent, onDelete } = open('song');

    expect($parent.querySelector('[data-action="add"]').textContent).toContain(LABEL.NEW_PROJECT);
    expect($parent.textContent).not.toContain(LABEL.DELETE);

    $parent.querySelector('[data-action="options"]').click();
    const [remove] = menuItems();
    expect(remove.textContent).toContain(LABEL.DELETE_PROJECT);

    remove.click();
    expect(onDelete).toHaveBeenCalledWith('song');
  });

  it('does not delete the default project', () => {
    const { $parent, onDelete } = open(WORKSPACE.DEFAULT_UUID);

    $parent.querySelector('[data-action="options"]').click();
    const [remove] = menuItems();
    expect(remove.textContent).toContain(LABEL.DELETE_PROJECT_DEFAULT);
    expect(remove.disabled).toBe(true);

    remove.click();
    expect(onDelete).not.toHaveBeenCalled();
  });
});
