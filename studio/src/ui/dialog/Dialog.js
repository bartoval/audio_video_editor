// @ts-check
import { icon } from '../icon/Icon';

/**
 * @typedef {'sm' | 'md' | 'lg' | 'fit'} DialogSize - fit: as wide as its content
 *
 * @typedef {Object} DialogOptions
 * @property {string} [title]
 * @property {DialogSize} [size]
 * @property {string} [className]
 * @property {string} [closeLabel] - accessible name of the close button
 * @property {boolean} [dismissible] - false: no close button, and neither Esc nor a click outside
 *   closes it; only close() does, for a choice that must be made
 * @property {() => void} [onClose] - after it closes, however: Esc, the close button, a click
 *   outside, close()
 *
 * @typedef {Object} Dialog
 * @property {HTMLDialogElement} el
 * @property {HTMLElement} body - the content goes here
 * @property {HTMLElement} footer - actions go here; hidden while empty
 * @property {() => void} open
 * @property {() => void} close
 * @property {() => boolean} isOpen
 * @property {(title: string) => void} setTitle
 * @property {() => void} destroy
 */

let count = 0;

/**
 * A modal dialog on the native <dialog>: the browser gives the backdrop, the top layer,
 * Esc to close, and focus kept inside and given back on close.
 * @param {DialogOptions} [options]
 * @returns {Dialog}
 */
export function createDialog({
  title = '',
  size = 'md',
  className = '',
  closeLabel = 'Close',
  dismissible = true,
  onClose
} = {}) {
  const titleId = `dialog-title-${++count}`;
  const el = document.createElement('dialog');
  el.className = ['dialog', `dialog--${size}`, className].filter(Boolean).join(' ');
  el.setAttribute('aria-labelledby', titleId);
  el.innerHTML = `
    <header class="dialog__header">
      <h2 class="dialog__title" id="${titleId}"></h2>
      <button type="button" class="button button--ghost button--icon button--sm" data-action="close">
        ${icon('x-lg')}
      </button>
    </header>
    <div class="dialog__body"></div>
    <footer class="dialog__footer"></footer>
  `;

  const $title = /** @type {HTMLElement} */ (el.querySelector('.dialog__title'));
  const body = /** @type {HTMLElement} */ (el.querySelector('.dialog__body'));
  const footer = /** @type {HTMLElement} */ (el.querySelector('.dialog__footer'));
  const $close = /** @type {HTMLElement} */ (el.querySelector('[data-action="close"]'));
  $close.setAttribute('aria-label', closeLabel);
  if (!dismissible) $close.remove();

  const setTitle = (/** @type {string} */ text) => {
    $title.textContent = text;
  };

  const close = () => {
    if (el.open) {
      el.close();
    }
  };

  // A footer without actions takes no room
  const syncFooter = () => {
    footer.hidden = footer.childElementCount === 0;
  };
  const footerObserver = new MutationObserver(syncFooter);
  footerObserver.observe(footer, { childList: true });
  syncFooter();

  $close.addEventListener('click', close);

  // Esc asks the dialog to cancel
  el.addEventListener('cancel', event => {
    if (!dismissible) event.preventDefault();
  });

  // A click on the backdrop lands on the dialog itself, outside its box
  el.addEventListener('click', event => {
    if (!dismissible || event.target !== el) {
      return;
    }

    const rect = el.getBoundingClientRect();
    const inside =
      event.clientX >= rect.left &&
      event.clientX <= rect.right &&
      event.clientY >= rect.top &&
      event.clientY <= rect.bottom;

    if (!inside) {
      close();
    }
  });

  el.addEventListener('close', () => onClose?.());

  setTitle(title);

  return {
    el,
    body,
    footer,
    open() {
      if (!el.isConnected) {
        document.body.append(el);
      }

      if (!el.open) {
        // Footer actions added just now must be focusable when the dialog picks its focus
        syncFooter();
        el.showModal();
      }
    },
    close,
    isOpen: () => el.open,
    setTitle,
    destroy() {
      footerObserver.disconnect();
      close();
      el.remove();
    }
  };
}
