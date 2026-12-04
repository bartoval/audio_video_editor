// @ts-check

import { effect } from '../../../lib/signal';
import { LABEL } from '../../../config/constants';
import { TOAST_DURATION, Z_INDEX } from '../../../config/ui';
import { icon } from '../../../ui';

/**
 * @typedef {{ id: string, type?: string, msg?: string, details?: string }} ToastMessage
 *
 * @typedef {Object} ToastViewOptions
 * @property {import('../../../lib/signal').ReadonlySignal<ToastMessage | null>} toast - the one shown
 * @property {(id: string) => void} onClose - closed, by the user or by the timer
 */

/** Icon of each kind; its color comes from the toast modifier (toast.css) */
const TOAST_ICONS = {
  success: 'check-circle',
  error: 'exclamation-circle',
  warning: 'exclamation-triangle',
  info: 'info-circle'
};
const KINDS = Object.keys(TOAST_ICONS);

/**
 * One toast at a time. It closes by itself after a while, except an error, a toast with its
 * details open, or while the pointer or the focus is on it.
 * @param {HTMLElement} $parent
 * @param {ToastViewOptions} options
 */
export function createToastView($parent, { toast, onClose }) {
  const el = document.createElement('div');
  el.className = 'app-toast';
  el.style.zIndex = String(Z_INDEX.toast);
  el.innerHTML = `
    <span data-ref="icon" class="app-toast__icon" aria-hidden="true"></span>
    <div class="app-toast__content">
      <p data-ref="body" class="app-toast__message"></p>
      <p data-ref="details-content" class="app-toast__details" hidden></p>
    </div>
    <div class="app-toast__actions">
      <button data-ref="details" type="button" class="button button--ghost button--sm" hidden>${LABEL.TOAST_DETAILS}</button>
      <button data-ref="close" type="button" class="button button--ghost button--icon button--sm" aria-label="${LABEL.CLOSE}">${icon('x-lg')}</button>
    </div>
  `;
  $parent.append(el);

  const ref = (/** @type {string} */ name) =>
    /** @type {HTMLElement} */ (el.querySelector(`[data-ref="${name}"]`));
  const $icon = ref('icon');
  const $body = ref('body');
  const $details = ref('details-content');
  const $detailsButton = ref('details');
  const $closeButton = ref('close');

  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;
  let autoHide = false;

  const close = () => {
    const current = toast.peek();
    if (current) onClose(current.id);
  };
  const stopTimer = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const startTimer = () => {
    stopTimer();
    if (autoHide) timer = setTimeout(close, TOAST_DURATION);
  };

  $closeButton.addEventListener('click', close);
  $detailsButton.addEventListener('click', () => {
    const open = $details.hidden;
    $details.hidden = !open;
    $detailsButton.textContent = open ? LABEL.TOAST_HIDE_DETAILS : LABEL.TOAST_DETAILS;
    // Once the details are open the toast stays until closed
    autoHide = false;
    stopTimer();
  });
  el.addEventListener('pointerenter', stopTimer);
  el.addEventListener('focusin', stopTimer);
  el.addEventListener('pointerleave', startTimer);
  el.addEventListener('focusout', event => {
    if (!el.contains(/** @type {Node | null} */ (event.relatedTarget))) startTimer();
  });

  const dispose = effect(() => {
    const current = toast.get();
    stopTimer();
    el.classList.toggle('is-visible', Boolean(current));
    if (!current) return;

    const { type = 'success', msg = '', details = '' } = current;
    const kind = KINDS.includes(type) ? type : 'success';

    $icon.innerHTML = icon(TOAST_ICONS[/** @type {keyof typeof TOAST_ICONS} */ (kind)]);
    $body.textContent = msg || type;
    $details.textContent = details;
    $details.hidden = true;
    $detailsButton.hidden = !details;
    $detailsButton.textContent = LABEL.TOAST_DETAILS;
    KINDS.forEach(name => el.classList.toggle(`app-toast--${name}`, name === kind));
    // Errors interrupt the screen reader; the rest waits for a pause
    el.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    el.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');

    autoHide = kind !== 'error';
    startTimer();
  });

  return {
    destroy() {
      dispose();
      stopTimer();
      el.remove();
    }
  };
}
