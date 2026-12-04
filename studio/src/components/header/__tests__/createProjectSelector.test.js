import { describe, it, expect, vi, afterEach } from 'vitest';
import { createProjectSelector } from '../view/createProjectSelector';
import { LABEL } from '../../../config/constants';

describe('createProjectSelector', () => {
  let selector;
  const projects = [
    { uuid: 'mix', title: 'Mix', hasLocalState: true },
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

  it('deletes any project, the only one too', () => {
    const { $parent, onDelete } = open('mix');
    selector.setState({ projects: [projects[0]] });

    openMenu($parent).click();

    expect(onDelete).toHaveBeenCalledWith('mix');
  });
});
