import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTabs } from '../Tabs';

const TABS = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Beta', tooltip: 'The second' },
  { id: 'c', label: 'Gamma', disabled: true, badge: 'Soon' }
];

describe('createTabs', () => {
  let tabs;
  let onSelect;
  const tab = id => tabs.el.querySelector(`[data-tab="${id}"]`);
  const press = key =>
    tab(tabs.getActive()).dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

  beforeEach(() => {
    document.body.innerHTML = '';
    onSelect = vi.fn();
    tabs = createTabs({ tabs: TABS, label: 'Panels', onSelect });
    document.body.append(tabs.el);
  });

  it('renders an accessible tab list with the first tab selected', () => {
    expect(tabs.el.getAttribute('role')).toBe('tablist');
    expect(tabs.el.getAttribute('aria-label')).toBe('Panels');
    expect(tab('a').getAttribute('aria-selected')).toBe('true');
    expect(tab('b').getAttribute('aria-selected')).toBe('false');
    expect(tab('c').disabled).toBe(true);
    expect(tab('c').querySelector('.tabs__badge').textContent).toBe('Soon');
  });

  it('tells what a tab is in its tooltip, when it has one', () => {
    expect(tab('b').dataset.tooltip).toBe('The second');
    expect(tab('a').hasAttribute('data-tooltip')).toBe(false);
  });

  it('lets a tab be disabled and enabled again', () => {
    tabs.setDisabled('b', true);
    tab('b').click();
    expect(tabs.getActive()).toBe('a');

    tabs.setDisabled('c', false);
    tab('c').click();
    expect(tabs.getActive()).toBe('c');
  });

  it('keeps only the selected tab in the Tab order', () => {
    expect(tab('a').tabIndex).toBe(0);
    expect(tab('b').tabIndex).toBe(-1);
  });

  it('selects and reports a clicked tab, ignoring disabled ones', () => {
    tab('b').click();
    tab('c').click();

    expect(tabs.getActive()).toBe('b');
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('moves with the arrow keys, skipping disabled tabs and wrapping around', () => {
    press('ArrowRight');
    expect(tabs.getActive()).toBe('b');

    press('ArrowRight');
    expect(tabs.getActive()).toBe('a');

    press('ArrowLeft');
    expect(tabs.getActive()).toBe('b');
    expect(document.activeElement).toBe(tab('b'));
  });

  it('jumps to the ends with Home and End', () => {
    press('End');
    expect(tabs.getActive()).toBe('b');

    press('Home');
    expect(tabs.getActive()).toBe('a');
  });

  it('select() changes the selection without reporting it', () => {
    tabs.select('b');

    expect(tab('b').getAttribute('aria-selected')).toBe('true');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('has a decorative indicator for the selected tab', () => {
    const $indicator = tabs.el.querySelector('.tabs__indicator');

    expect($indicator.getAttribute('aria-hidden')).toBe('true');
    expect(tabs.el.querySelectorAll('[role="tab"]')).toHaveLength(3);
  });

  it("fills a ring with a tab's progress and removes it on null", () => {
    tabs.setProgress('b', 0.42);

    const $ring = tab('b').querySelector('.tabs__progress');
    expect($ring.style.getPropertyValue('--tabs-progress')).toBe('42%');
    expect(tab('b').textContent).toContain('42%');

    tabs.setProgress('b', 0.5);
    expect(tab('b').querySelectorAll('.tabs__progress')).toHaveLength(1);

    tabs.setProgress('b', null);
    expect(tab('b').querySelector('.tabs__progress')).toBeNull();
  });

  it('removes itself on destroy', () => {
    tabs.destroy();

    expect(document.querySelector('.tabs')).toBeNull();
  });
});
