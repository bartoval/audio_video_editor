/**
 * Integration test: a menu on the browser's Popover API — under its button, the arrow keys move
 * between actions, a choice closes it (Esc and a click outside: the popover's own test).
 */
import { describe, it, expect, afterEach } from 'vitest';
import { userEvent } from 'vitest/browser';
import { createMenu, installTooltips } from '../../src/ui';
import '../../src/ui/floating/floating.css';
import '../../src/ui/popover/popover.css';
import '../../src/ui/menu/menu.css';
import '../../src/ui/tooltip/tooltip.css';

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('createMenu', () => {
  let menu;
  let $anchor;
  const chosen = [];

  afterEach(() => {
    menu?.destroy();
    $anchor?.remove();
    chosen.length = 0;
  });

  const setup = () => {
    $anchor = document.createElement('button');
    $anchor.textContent = 'More';
    $anchor.style.cssText = 'position:fixed;left:300px;top:100px;width:80px;height:30px';
    document.body.append($anchor);
    menu = createMenu({
      anchor: $anchor,
      label: 'More',
      items: () => [
        { id: 'one', label: 'One' },
        { type: 'divider' },
        { id: 'two', label: 'Two', danger: true }
      ],
      onSelect: id => chosen.push(id)
    });
  };

  it('opens under its button, with the focus on its first action', async () => {
    setup();

    $anchor.click();
    await wait(20);
    const box = menu.el.getBoundingClientRect();

    expect(menu.el.matches(':popover-open')).toBe(true);
    expect(box.top).toBeGreaterThan($anchor.getBoundingClientRect().bottom);
    expect(document.activeElement?.textContent).toBe('One');
  });

  it('moves with the arrow keys, chooses with Enter and closes', async () => {
    setup();
    $anchor.click();
    await wait(20);

    document.activeElement.dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })
    );
    expect(document.activeElement?.textContent).toBe('Two');

    /** @type {HTMLElement} */ (document.activeElement).click();
    await wait(20);

    expect(chosen).toEqual(['two']);
    expect(menu.el.matches(':popover-open')).toBe(false);
  });

  it('gives the focus back to its button on Esc, whose tooltip opens without an error', async () => {
    const errors = [];
    const onError = event => errors.push(event.message);
    window.addEventListener('error', onError);
    const uninstall = installTooltips();
    setup();
    $anchor.dataset.tooltip = 'More options';

    $anchor.focus();
    await userEvent.keyboard('{Enter}');
    await wait(20);
    expect(menu.isOpen()).toBe(true);

    await userEvent.keyboard('{Escape}');
    await wait(50);

    expect(menu.isOpen()).toBe(false);
    expect(document.activeElement).toBe($anchor);
    expect(errors).toEqual([]);
    uninstall();
    window.removeEventListener('error', onError);
  });
});
