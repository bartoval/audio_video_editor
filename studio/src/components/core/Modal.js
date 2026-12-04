import { LABEL } from '../../config/constants';
import { buttonClass, createDialog } from '../../ui';

/**
 * Modal - a dialog with Cancel / Confirm actions
 *
 * Usage:
 *   const modal = new Modal({ title: 'Confirm' });
 *   modal.show({ body: '<p>Are you sure?</p>', confirmText: 'Yes', onConfirm: () => {} });
 *   modal.hide();
 *
 * onCancel runs when the user closes it (Cancel, Esc, the close button, a click outside),
 * not on hide(): the code that hides it after a confirm is not cancelling.
 */
export default class Modal {
  #dialog = null;
  #$confirmBtn = null;
  #$cancelBtn = null;
  #onConfirm = null;
  #onCancel = null;
  #isHiding = false;

  constructor(options = {}) {
    const { title = '', size = 'md', className = '', showFooter = true } = options;

    this.#onConfirm = options.onConfirm || null;
    this.#onCancel = options.onCancel || null;

    this.#dialog = createDialog({
      title,
      size,
      className,
      closeLabel: LABEL.CLOSE,
      onClose: () => this.#handleClosed()
    });

    this.#$cancelBtn = document.createElement('button');
    this.#$cancelBtn.type = 'button';
    this.#$cancelBtn.className = buttonClass();
    this.#$cancelBtn.textContent = LABEL.CANCEL;
    this.#$cancelBtn.addEventListener('click', () => this.#dialog.close());

    this.#$confirmBtn = document.createElement('button');
    this.#$confirmBtn.type = 'button';
    this.#$confirmBtn.className = buttonClass({ variant: 'primary' });
    this.#$confirmBtn.textContent = LABEL.CREATE;
    this.#$confirmBtn.addEventListener('click', () => this.#onConfirm?.());

    this.#setFooter(showFooter);

    // Enter in a field confirms, as a form would
    this.#dialog.el.addEventListener('keydown', event => {
      if (event.key === 'Enter' && /** @type {HTMLElement} */ (event.target).tagName === 'INPUT') {
        event.preventDefault();
        this.#onConfirm?.();
      }
    });
  }

  show(options = {}) {
    const {
      title,
      body = '',
      confirmText = LABEL.CREATE,
      confirmVariant = 'primary',
      cancelText = LABEL.CANCEL,
      showFooter = true,
      onConfirm,
      onCancel,
      preserveBody = false
    } = options;

    if (title) {
      this.#dialog.setTitle(title);
    }

    if (!preserveBody) {
      this.#dialog.body.innerHTML = body;
    }

    this.#$confirmBtn.textContent = confirmText;
    this.#$confirmBtn.className = buttonClass({ variant: confirmVariant });
    this.#$cancelBtn.textContent = cancelText;
    this.#setFooter(showFooter);

    if (onConfirm) {
      this.#onConfirm = onConfirm;
    }

    if (onCancel) {
      this.#onCancel = onCancel;
    }

    const $first = this.#markFirstFocus();
    this.#dialog.open();
    $first?.focus();
  }

  hide() {
    if (!this.#dialog.isOpen()) {
      return;
    }

    this.#isHiding = true;
    this.#dialog.close();
  }

  isOpen() {
    return this.#dialog.isOpen();
  }

  setBody(html) {
    this.#dialog.body.innerHTML = html;
  }

  /** Return modal body element for embedding custom views */
  getBody() {
    return this.#dialog.body;
  }

  destroy() {
    this.#isHiding = true;
    this.#dialog.destroy();
  }

  #setFooter(showFooter) {
    if (showFooter) {
      this.#dialog.footer.replaceChildren(this.#$cancelBtn, this.#$confirmBtn);
    } else {
      this.#dialog.footer.replaceChildren();
    }
  }

  /**
   * What the dialog focuses when it opens: a field to type in, else Cancel, never the
   * destructive action. The dialog moves focus to the element marked autofocus.
   */
  #markFirstFocus() {
    this.#dialog.el
      .querySelectorAll('[autofocus]')
      .forEach($el => $el.removeAttribute('autofocus'));
    const $target =
      this.#dialog.body.querySelector('input, textarea, select') ||
      (this.#dialog.footer.contains(this.#$cancelBtn) ? this.#$cancelBtn : null);
    $target?.setAttribute('autofocus', '');

    return $target;
  }

  #handleClosed() {
    const isHiding = this.#isHiding;
    this.#isHiding = false;

    if (!isHiding) {
      this.#onCancel?.();
    }
  }
}
