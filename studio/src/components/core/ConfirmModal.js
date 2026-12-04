import Modal from './Modal';
import { LABEL } from '../../config/constants';

/**
 * ConfirmModal - modal for confirmation dialogs
 *
 * Usage:
 *   const confirmed = await ConfirmModal.show({
 *     title: 'Delete Track',
 *     message: 'Are you sure you want to delete this track?',
 *     confirmText: 'Delete',
 *     danger: true
 *   });
 */
class ConfirmModal extends Modal {
  static #instance = null;

  constructor() {
    super({ title: LABEL.CONFIRM });
  }

  static getInstance() {
    if (!ConfirmModal.#instance) {
      ConfirmModal.#instance = new ConfirmModal();
    }

    return ConfirmModal.#instance;
  }

  static show(options) {
    return ConfirmModal.getInstance().confirm(options);
  }

  confirm(options = {}) {
    const {
      title = LABEL.CONFIRM,
      message = '',
      confirmText = LABEL.DELETE,
      cancelText = LABEL.CANCEL,
      danger = false
    } = options;

    return new Promise(resolve => {
      super.show({
        title,
        body: '<p data-ref="message"></p>',
        confirmText,
        confirmVariant: danger ? 'danger' : 'primary',
        cancelText,
        onConfirm: () => {
          this.hide();
          resolve(true);
        },
        onCancel: () => {
          resolve(false);
        }
      });

      // As text: messages carry file names, which must never be read as markup
      const $message = this.getBody()?.querySelector('[data-ref="message"]');

      if ($message) {
        $message.textContent = message;
      }
    });
  }
}

export default ConfirmModal;
