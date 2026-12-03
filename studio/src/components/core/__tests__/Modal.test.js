import { describe, it, expect, vi, afterEach } from 'vitest';
import Modal from '../Modal';

describe('Modal', () => {
  let modal;

  afterEach(() => {
    modal?.destroy();
  });

  it('cancels when the user closes it', () => {
    const onCancel = vi.fn();
    modal = new Modal({ onCancel });
    modal.show({ title: 'Delete', body: '<p>Sure?</p>' });

    const $cancel = [...document.querySelectorAll('dialog[open] button')].find(
      $button => $button.textContent === 'Cancel'
    );
    $cancel.click();

    expect(modal.isOpen()).toBe(false);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it('does not cancel when the code hides it after a confirm', () => {
    const onCancel = vi.fn();
    const onConfirm = vi.fn(() => modal.hide());
    modal = new Modal({ onCancel, onConfirm });
    modal.show({ title: 'Delete', confirmText: 'Delete', confirmVariant: 'danger' });

    document.querySelector('dialog[open] .button--danger').click();

    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(onCancel).not.toHaveBeenCalled();
    expect(modal.isOpen()).toBe(false);
  });

  it('confirms with Enter in a field, and focuses it on open', () => {
    const onConfirm = vi.fn();
    modal = new Modal({ onConfirm });
    modal.show({ body: '<input type="text" data-ref="title-input">' });

    const $input = modal.getBody().querySelector('input');
    expect(document.activeElement).toBe($input);

    $input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
