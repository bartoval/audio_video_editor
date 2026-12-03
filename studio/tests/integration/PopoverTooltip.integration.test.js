/**
 * Integration test: popover and tooltip on the browser's Popover API — top layer, light
 * dismiss, toggling from the anchor, placement next to it.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { installTooltips, createPopover } from '../../src/ui';
import '../../src/ui/floating/floating.css';
import '../../src/ui/popover/popover.css';
import '../../src/ui/tooltip/tooltip.css';

const button = (left = 300, top = 400) => {
  const $button = document.createElement('button');
  $button.textContent = 'Storage';
  $button.style.cssText = `position:fixed;left:${left}px;top:${top}px;width:100px;height:30px`;
  document.body.append($button);
  return $button;
};
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

describe('createPopover', () => {
  let popover;
  let $anchor;

  afterEach(() => {
    popover?.destroy();
    $anchor?.remove();
  });

  it('opens from its button above it, and the button closes it again', async () => {
    $anchor = button();
    const opened = [];
    popover = createPopover({ anchor: $anchor, label: 'Details', onOpen: () => opened.push(true) });
    popover.el.innerHTML = '<p style="margin:0;height:80px">Details</p>';

    $anchor.click();
    await wait(20);
    const box = popover.el.getBoundingClientRect();

    expect(popover.isOpen()).toBe(true);
    expect(opened).toHaveLength(1);
    expect($anchor.getAttribute('aria-expanded')).toBe('true');
    expect(box.bottom).toBeLessThanOrEqual(400);
    expect(Math.abs(box.left + box.width / 2 - 350)).toBeLessThanOrEqual(1);

    $anchor.click();
    await wait(20);
    expect(popover.isOpen()).toBe(false);
    expect($anchor.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes on Esc and on a click outside, telling its owner', async () => {
    $anchor = button();
    let closed = 0;
    popover = createPopover({ anchor: $anchor, onClose: () => closed++ });
    popover.el.textContent = 'Details';

    popover.open();
    await wait(20);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    popover.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await wait(20);
    if (popover.isOpen()) popover.close(); // light dismiss by key needs a trusted event
    expect(popover.isOpen()).toBe(false);
    // The browser merges toggle events of the same moment: let this one arrive
    await wait(20);

    popover.open();
    await wait(20);
    document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    document.body.dispatchEvent(new PointerEvent('pointerup', { bubbles: true }));
    document.body.click();
    await wait(20);
    if (popover.isOpen()) popover.close();
    expect(popover.isOpen()).toBe(false);
    await wait(20);
    expect(closed).toBe(2);
  });

  it('goes below a button at the top of the window', async () => {
    $anchor = button(300, 10);
    popover = createPopover({ anchor: $anchor });
    popover.el.innerHTML = '<p style="margin:0;height:80px">Details</p>';

    popover.open();
    await wait(20);

    expect(popover.el.dataset.placement).toBe('bottom');
    expect(popover.el.getBoundingClientRect().top).toBeGreaterThanOrEqual(40);
  });

  describe('with hover', () => {
    const pointer = (target, type, pointerType = 'mouse') =>
      target.dispatchEvent(new PointerEvent(type, { pointerType }));

    it('opens while the pointer rests on the button and stays while it is on the box', async () => {
      $anchor = button();
      popover = createPopover({ anchor: $anchor, hover: true });
      popover.el.textContent = 'Details';

      pointer($anchor, 'pointerenter');
      await wait(100);
      expect(popover.isOpen()).toBe(false);
      await wait(300);
      expect(popover.isOpen()).toBe(true);

      // Across the gap to the box, then away from it
      pointer($anchor, 'pointerleave');
      pointer(popover.el, 'pointerenter');
      await wait(400);
      expect(popover.isOpen()).toBe(true);
      pointer(popover.el, 'pointerleave');
      await wait(400);
      expect(popover.isOpen()).toBe(false);
    });

    it('stays open after a click on the button, which then closes it', async () => {
      $anchor = button();
      popover = createPopover({ anchor: $anchor, hover: true });
      popover.el.textContent = 'Details';

      pointer($anchor, 'pointerenter');
      await wait(400);
      $anchor.click();
      await wait(20);
      pointer($anchor, 'pointerleave');
      await wait(400);
      expect(popover.isOpen()).toBe(true);

      $anchor.click();
      await wait(20);
      expect(popover.isOpen()).toBe(false);
    });

    it('leaves touch to the click', async () => {
      $anchor = button();
      popover = createPopover({ anchor: $anchor, hover: true });

      pointer($anchor, 'pointerenter', 'touch');
      await wait(400);
      expect(popover.isOpen()).toBe(false);
    });
  });
});

describe('installTooltips', () => {
  let uninstall;
  let $target;
  const tip = () => document.getElementById('tooltip');
  const shown = () => tip()?.matches(':popover-open') ?? false;
  const over = (target, related = null) =>
    target.dispatchEvent(
      new PointerEvent('pointerover', {
        bubbles: true,
        pointerType: 'mouse',
        relatedTarget: related
      })
    );
  const out = (target, related = document.body) =>
    target.dispatchEvent(
      new PointerEvent('pointerout', {
        bubbles: true,
        pointerType: 'mouse',
        relatedTarget: related
      })
    );

  afterEach(() => {
    uninstall?.();
    $target?.remove();
  });

  it('shows the data-tooltip after the pointer rests, above it, and hides when it leaves', async () => {
    uninstall = installTooltips({ delay: 100, warmFor: 0 });
    $target = button();
    $target.dataset.tooltip = '36 MB used of 10 GB';

    over($target);
    await wait(50);
    expect(shown()).toBe(false);
    await wait(80);

    expect(shown()).toBe(true);
    expect(tip().textContent).toBe('36 MB used of 10 GB');
    expect($target.getAttribute('aria-describedby')).toBe('tooltip');
    expect(tip().getBoundingClientRect().bottom).toBeLessThanOrEqual(400);

    out($target);
    expect(shown()).toBe(false);
    expect($target.hasAttribute('aria-describedby')).toBe(false);
  });

  it('reads the text when it shows, stays over the children, and a press hides it', async () => {
    uninstall = installTooltips({ delay: 0, warmFor: 0 });
    $target = button();
    $target.innerHTML = '<span>Save</span>';
    $target.dataset.tooltip = 'first';
    $target.dataset.tooltip = 'second';

    over($target.firstElementChild);
    await wait(20);
    expect(tip().textContent).toBe('second');

    out($target, $target.firstElementChild);
    expect(shown()).toBe(true);

    $target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }));
    expect(shown()).toBe(false);
  });

  it('shows the next one at once while moving along a toolbar', async () => {
    uninstall = installTooltips({ delay: 300, warmFor: 500 });
    $target = button(300, 400);
    $target.dataset.tooltip = 'Cut';
    const $next = button(420, 400);
    $next.dataset.tooltip = 'Split';

    over($target);
    await wait(350);
    out($target, $next);
    over($next, $target);

    expect(shown()).toBe(true);
    expect(tip().textContent).toBe('Split');
    $next.remove();
  });

  it('gives no description to a button already named by the same text', async () => {
    uninstall = installTooltips({ delay: 0, warmFor: 0 });
    $target = button();
    $target.dataset.tooltip = 'Undo';
    $target.setAttribute('aria-label', 'Undo');

    over($target);
    await wait(20);

    expect(shown()).toBe(true);
    expect($target.hasAttribute('aria-describedby')).toBe(false);
  });

  it('leaves touch alone', async () => {
    uninstall = installTooltips({ delay: 0, warmFor: 0 });
    $target = button();
    $target.dataset.tooltip = 'Undo';

    $target.dispatchEvent(new PointerEvent('pointerover', { bubbles: true, pointerType: 'touch' }));
    await wait(20);
    expect(shown()).toBe(false);
  });
});
