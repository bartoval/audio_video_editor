import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { signal } from '../../../../lib/signal';
import { uiStore } from '../../../../store';
import { LABEL } from '../../../../config/constants';
import { TOAST_DURATION } from '../../../../config/ui';
import { createToastView } from '../createToastView';
import ToastPresenter from '../ToastPresenter';

const message = $el => $el.querySelector('.app-toast__message').textContent;

describe('createToastView', () => {
  let toast;
  let onClose;
  let view;
  const $el = () => document.querySelector('.app-toast');

  beforeEach(() => {
    vi.useFakeTimers();
    toast = signal(null);
    onClose = vi.fn();
    view = createToastView(document.body, { toast, onClose });
  });

  afterEach(() => {
    view.destroy();
    vi.useRealTimers();
  });

  it('shows the toast it is given, and nothing without one', () => {
    expect($el().classList.contains('is-visible')).toBe(false);

    toast.set({ id: 't1', type: 'warning', msg: 'Careful' });

    expect($el().classList.contains('is-visible')).toBe(true);
    expect($el().classList.contains('app-toast--warning')).toBe(true);
    expect(message($el())).toBe('Careful');
  });

  it('reports the toast closed by its button', () => {
    toast.set({ id: 't1', type: 'info', msg: 'Hello' });

    $el().querySelector('[data-ref="close"]').click();

    expect(onClose).toHaveBeenCalledWith('t1');
  });

  it('closes by itself after a while, but not an error', () => {
    toast.set({ id: 't1', type: 'success', msg: 'Saved' });
    vi.advanceTimersByTime(TOAST_DURATION);
    expect(onClose).toHaveBeenCalledWith('t1');

    toast.set({ id: 't2', type: 'error', msg: 'Failed' });
    vi.advanceTimersByTime(TOAST_DURATION * 2);
    expect(onClose).toHaveBeenCalledTimes(1);
    expect($el().getAttribute('role')).toBe('alert');
  });

  it('waits while the pointer is on it', () => {
    toast.set({ id: 't1', type: 'success', msg: 'Saved' });

    $el().dispatchEvent(new Event('pointerenter'));
    vi.advanceTimersByTime(TOAST_DURATION * 2);
    expect(onClose).not.toHaveBeenCalled();

    $el().dispatchEvent(new Event('pointerleave'));
    vi.advanceTimersByTime(TOAST_DURATION);
    expect(onClose).toHaveBeenCalledWith('t1');
  });

  it('stays once its details are open', () => {
    toast.set({ id: 't1', type: 'success', msg: 'Saved', details: 'Where and how' });
    const $button = $el().querySelector('[data-ref="details"]');

    $button.click();
    vi.advanceTimersByTime(TOAST_DURATION * 2);

    expect($el().querySelector('.app-toast__details').hidden).toBe(false);
    expect($button.textContent).toBe(LABEL.TOAST_HIDE_DETAILS);
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe('ToastPresenter', () => {
  let presenter;

  beforeEach(() => {
    uiStore.setState({ toasts: [] });
    presenter = new ToastPresenter(document.body);
  });

  afterEach(() => {
    presenter.destroy();
  });

  it('shows the queue one at a time: the next as soon as the first is closed', () => {
    uiStore.actions.pushToast({ type: 'info', msg: 'First' });
    uiStore.actions.pushToast({ type: 'info', msg: 'Second' });
    const $toast = document.querySelector('.app-toast');

    expect(message($toast)).toBe('First');

    $toast.querySelector('[data-ref="close"]').click();

    expect(uiStore.getState().toasts).toHaveLength(1);
    expect(message($toast)).toBe('Second');
  });
});
