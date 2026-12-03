import { describe, it, expect, vi, afterEach } from 'vitest';
import { createDialog } from '../Dialog';

describe('createDialog', () => {
  let dialog;

  afterEach(() => {
    dialog?.destroy();
  });

  it('opens as a modal dialog named by its title', () => {
    dialog = createDialog({ title: 'Remove all markers', size: 'sm' });
    dialog.open();

    expect(dialog.isOpen()).toBe(true);
    expect(dialog.el.isConnected).toBe(true);
    expect(dialog.el.classList.contains('dialog--sm')).toBe(true);

    const titleId = dialog.el.getAttribute('aria-labelledby');
    expect(document.getElementById(titleId).textContent).toBe('Remove all markers');
  });

  it('tells every close, from the close button too', () => {
    const onClose = vi.fn();
    dialog = createDialog({ onClose });
    dialog.open();

    dialog.el.querySelector('[data-action="close"]').click();

    expect(dialog.isOpen()).toBe(false);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('stays open for a choice that must be made: no close button, no Esc, no click outside', () => {
    dialog = createDialog({ dismissible: false });
    dialog.open();

    expect(dialog.el.querySelector('[data-action="close"]')).toBeNull();
    const cancel = new Event('cancel', { cancelable: true });
    dialog.el.dispatchEvent(cancel);
    expect(cancel.defaultPrevented).toBe(true);
    dialog.el.dispatchEvent(new MouseEvent('click', { bubbles: true, clientX: -10, clientY: -10 }));
    expect(dialog.isOpen()).toBe(true);

    dialog.close();
    expect(dialog.isOpen()).toBe(false);
  });

  it('hides the footer while it has no actions', async () => {
    dialog = createDialog();
    expect(dialog.footer.hidden).toBe(true);

    dialog.footer.append(document.createElement('button'));
    await Promise.resolve();

    expect(dialog.footer.hidden).toBe(false);
  });

  it('leaves the page on destroy', () => {
    dialog = createDialog();
    dialog.open();
    dialog.destroy();

    expect(dialog.el.isConnected).toBe(false);
  });
});
