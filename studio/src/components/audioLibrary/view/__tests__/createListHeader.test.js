import { describe, it, expect, vi, afterEach } from 'vitest';
import { createListHeader } from '../createListHeader';
import { LABEL } from '../../../../config/constants';

describe('createListHeader', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const make = () => {
    const header = createListHeader(document.body);
    const handlers = { onSelectAll: vi.fn(), onDeleteSelected: vi.fn(), onAddToTimeline: vi.fn() };
    header.bind(handlers);
    const $ = selector => document.querySelector(selector);

    return {
      header,
      handlers,
      $add: $('.library-add-to-timeline'),
      $delete: $('.library-delete-selected'),
      $selectAll: $('.library-select-all')
    };
  };

  it('says what each button does, its full name in the tooltip', () => {
    const { $add, $delete, $selectAll } = make();
    expect($add.textContent.trim()).toBe(LABEL.LIBRARY_ADD);
    expect($add.dataset.tooltip).toBe(LABEL.LIBRARY_ADD_TO_TIMELINE);
    expect($delete.textContent.trim()).toBe(LABEL.LIBRARY_DELETE);
    expect($delete.dataset.tooltip).toBe(LABEL.LIBRARY_DELETE_SELECTED);
    expect($selectAll.textContent.trim()).toBe(LABEL.LIBRARY_SELECT_ALL);
  });

  it('adds and deletes the selection, usable once something is selected', () => {
    const { header, handlers, $add, $delete } = make();
    expect($add.disabled).toBe(true);
    expect($delete.disabled).toBe(true);

    header.updateState({ count: 3, selectedCount: 2, allSelected: false });
    expect($add.disabled).toBe(false);
    expect($delete.disabled).toBe(false);
    expect(document.querySelector('.library-count').textContent).toBe(LABEL.LIBRARY_SELECTED(2, 3));
    // Each says how many it acts on
    expect($add.textContent.trim()).toBe(LABEL.COUNTED(LABEL.LIBRARY_ADD, 2));
    expect($delete.textContent.trim()).toBe(LABEL.COUNTED(LABEL.LIBRARY_DELETE, 2));

    $add.click();
    $delete.click();
    expect(handlers.onAddToTimeline).toHaveBeenCalledTimes(1);
    expect(handlers.onDeleteSelected).toHaveBeenCalledTimes(1);

    header.updateState({ count: 1, selectedCount: 0, allSelected: false });
    expect($add.disabled).toBe(true);
    expect($delete.disabled).toBe(true);
    expect($add.textContent.trim()).toBe(LABEL.LIBRARY_ADD);
  });

  it('selects all, then stays pressed and offers to select none', () => {
    const { header, handlers, $selectAll } = make();

    $selectAll.click();
    expect(handlers.onSelectAll).toHaveBeenCalled();

    header.updateState({ count: 2, selectedCount: 2, allSelected: true });
    expect($selectAll.getAttribute('aria-pressed')).toBe('true');
    expect($selectAll.textContent).toBe(LABEL.LIBRARY_DESELECT_ALL);
  });
});
