import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMenu } from '../Menu';

describe('createMenu', () => {
  let $anchor;
  let menu;
  let onSelect;
  let disabled;

  const actions = () => [...menu.el.querySelectorAll('[role="menuitem"]')];
  const key = name =>
    menu.el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true }));

  beforeEach(() => {
    $anchor = document.createElement('button');
    document.body.append($anchor);
    onSelect = vi.fn();
    disabled = false;
    menu = createMenu({
      anchor: $anchor,
      label: 'Options',
      items: () => [
        { id: 'copy', label: 'Copy', icon: 'copy' },
        { id: 'rename', label: 'Rename', disabled },
        { type: 'divider' },
        { id: 'delete', label: 'Delete', danger: true }
      ],
      onSelect
    });
  });

  afterEach(() => {
    menu.destroy();
    $anchor.remove();
  });

  it('opens from its button, a menu with the items of that moment', () => {
    $anchor.click();

    expect(menu.isOpen()).toBe(true);
    expect(menu.el.getAttribute('role')).toBe('menu');
    expect($anchor.getAttribute('aria-haspopup')).toBe('menu');
    expect(actions().map($item => $item.dataset.id)).toEqual(['copy', 'rename', 'delete']);
    expect(menu.el.querySelector('[role="separator"]')).not.toBeNull();
    expect(document.activeElement).toBe(actions()[0]);

    menu.close();
    disabled = true;
    menu.open();

    expect(actions()[1].disabled).toBe(true);
  });

  it('says why a disabled action is off', () => {
    menu.destroy();
    menu = createMenu({
      anchor: $anchor,
      label: 'Options',
      items: () => [{ id: 'delete', label: 'Delete', disabled: true, tooltip: 'Not this one' }],
      onSelect
    });
    menu.open();

    expect(actions()[0].dataset.tooltip).toBe('Not this one');
  });

  it('reports the action chosen and closes', () => {
    menu.open();

    actions()[2].click();

    expect(onSelect).toHaveBeenCalledWith('delete');
    expect(menu.isOpen()).toBe(false);
  });

  it('moves between its actions with the arrow keys, Home and End, past the disabled ones', () => {
    disabled = true;
    menu.open();

    key('ArrowDown');
    expect(document.activeElement.dataset.id).toBe('delete');
    key('ArrowDown');
    expect(document.activeElement.dataset.id).toBe('copy');
    key('ArrowUp');
    expect(document.activeElement.dataset.id).toBe('delete');
    key('Home');
    expect(document.activeElement.dataset.id).toBe('copy');
    key('End');
    expect(document.activeElement.dataset.id).toBe('delete');
  });

  it('shows a label as text, never as markup', () => {
    menu.destroy();
    menu = createMenu({
      anchor: $anchor,
      label: 'Options',
      items: () => [{ id: 'x', label: '<b>bold</b>' }],
      onSelect
    });
    menu.open();

    expect(actions()[0].textContent).toBe('<b>bold</b>');
  });
});
