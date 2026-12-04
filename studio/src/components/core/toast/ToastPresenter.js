// @ts-check

import { fromStore } from '../../../lib/signal';
import { uiStore } from '../../../store';
import { createToastView } from './createToastView';

/** The toasts queued in uiStore, shown one at a time: the first until it is closed. */
export default class ToastPresenter {
  #view;

  /** @param {HTMLElement} $parent */
  constructor($parent) {
    const toast = fromStore(uiStore, () => uiStore.getState().toasts[0] ?? null);

    this.#view = createToastView($parent, {
      toast,
      onClose: id => uiStore.actions.removeToast(id)
    });
  }

  destroy() {
    this.#view.destroy();
  }
}
