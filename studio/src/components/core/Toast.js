import { View } from '../../lib';
import { TOAST_DURATION, Z_INDEX } from '../../config/ui';
import { uiStore } from '../../store';
import { icon } from '../../ui';

/** Icon of each kind; its color comes from the toast modifier (toast.css) */
const TOAST_ICONS = {
  success: 'check-circle',
  error: 'exclamation-circle',
  warning: 'exclamation-triangle',
  info: 'info-circle'
};
const KINDS = Object.keys(TOAST_ICONS);

export default class Toast extends View {
  #$icon = null;
  #$body = null;
  #$details = null;
  #$detailsBtn = null;
  #$closeBtn = null;
  #hideTimeout = null;
  #autoHide = false;
  #currentToast = null;
  #unsubscribeStore = null;

  constructor($parent) {
    super($parent);
    this.mount();
  }

  template() {
    return `
      <div class="app-toast" role="status" aria-live="polite" style="z-index: ${Z_INDEX.toast};">
        <span data-ref="icon" class="app-toast__icon" aria-hidden="true"></span>
        <div class="app-toast__content">
          <p data-ref="body" class="app-toast__message"></p>
          <p data-ref="details-content" class="app-toast__details" hidden></p>
        </div>
        <div class="app-toast__actions">
          <button data-ref="details" type="button" class="button button--ghost button--sm" hidden>Details</button>
          <button data-ref="close" type="button" class="button button--ghost button--icon button--sm" aria-label="Close">${icon('x-lg')}</button>
        </div>
      </div>
    `;
  }

  render() {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = this.template();
    this.$node = wrapper.firstElementChild;
    this.$parent.appendChild(this.$node);

    this.#$icon = this.$node.querySelector('[data-ref="icon"]');
    this.#$body = this.$node.querySelector('[data-ref="body"]');
    this.#$details = this.$node.querySelector('[data-ref="details-content"]');
    this.#$detailsBtn = this.$node.querySelector('[data-ref="details"]');
    this.#$closeBtn = this.$node.querySelector('[data-ref="close"]');
  }

  onMount() {
    this.#$closeBtn.addEventListener('click', () => this.#handleClose());
    this.#$detailsBtn.addEventListener('click', () => this.#toggleDetails());

    // The countdown stops while the pointer or the focus is on the toast
    this.$node.addEventListener('pointerenter', () => this.#stopTimer());
    this.$node.addEventListener('focusin', () => this.#stopTimer());
    this.$node.addEventListener('pointerleave', () => this.#startTimer());
    this.$node.addEventListener('focusout', event => {
      if (!this.$node.contains(/** @type {Node} */ (event.relatedTarget))) {
        this.#startTimer();
      }
    });

    this.#unsubscribeStore = uiStore.subscribe(state => {
      this.#handleToastQueue(state.toasts);
    });
  }

  onDestroy() {
    if (this.#unsubscribeStore) {
      this.#unsubscribeStore();
    }

    this.#stopTimer();
    super.onDestroy();
  }

  #handleToastQueue(toasts) {
    if (!this.#currentToast && toasts.length > 0) {
      const toast = toasts[0];
      this.#currentToast = toast;
      this.#show(toast);
    }
  }

  #handleClose() {
    if (this.#currentToast) {
      uiStore.actions.removeToast(this.#currentToast.id);
      this.#currentToast = null;
    }

    this.#hide();
  }

  #show({ type = 'success', msg = '', details = '' } = {}) {
    if (!type) {
      return false;
    }

    this.#stopTimer();

    const kind = KINDS.includes(type) ? type : 'success';

    this.#$icon.innerHTML = icon(TOAST_ICONS[kind]);
    this.#$body.textContent = msg || type;
    this.#$details.textContent = details;
    this.#$details.hidden = true;
    this.#$detailsBtn.hidden = !details;
    this.#$detailsBtn.textContent = 'Details';

    KINDS.forEach(name => this.$node.classList.toggle(`app-toast--${name}`, name === kind));
    // Errors interrupt the screen reader; the rest waits for a pause
    this.$node.setAttribute('role', kind === 'error' ? 'alert' : 'status');
    this.$node.setAttribute('aria-live', kind === 'error' ? 'assertive' : 'polite');
    this.$node.classList.add('is-visible');

    this.#autoHide = kind !== 'error';
    this.#startTimer();

    return true;
  }

  #startTimer() {
    this.#stopTimer();

    if (this.#autoHide) {
      this.#hideTimeout = setTimeout(() => this.#handleClose(), TOAST_DURATION);
    }
  }

  #stopTimer() {
    clearTimeout(this.#hideTimeout);
    this.#hideTimeout = null;
  }

  #toggleDetails() {
    const isVisible = !this.#$details.hidden;
    this.#$details.hidden = isVisible;
    this.#$detailsBtn.textContent = isVisible ? 'Details' : 'Hide';

    // Once the details are open the toast stays until closed
    this.#autoHide = false;
    this.#stopTimer();
  }

  #hide() {
    this.$node.classList.remove('is-visible');
    this.#stopTimer();
  }
}
