// @ts-check

import { effect } from '../../../../lib/signal';
import { LABEL } from '../../../../config/constants';
import { bindDisclosure, disclosureChevron } from '../../../../ui';

/**
 * @template T
 * @typedef {import('../../../../lib/signal').ReadonlySignal<T>} ReadonlySignal
 */

/**
 * @typedef {Object} EffectSlotOptions
 * @property {string} id - unique on the page, for the body's id
 * @property {string} title
 * @property {string} onLabel - the switch's accessible name
 * @property {string} [onHint] - what the switch does, on hover: off bypasses and keeps settings
 * @property {string} lampColor - the switch's lamp, the effect's colour (a CSS colour)
 * @property {string} [className] - the effect's own class, for its body's layout
 * @property {ReadonlySignal<boolean>} enabled - a clip is selected
 * @property {ReadonlySignal<boolean>} on - the effect plays; off, it stays there to set
 * @property {ReadonlySignal<boolean>} changed - not the project's: a change not applied yet
 * @property {ReadonlySignal<string>} summary - what it does, in a few words, read while closed
 * @property {() => void} onBypass - the switch was turned
 */

/**
 * An effect's slot in the Inspector (ADR 017): a head with the effect's name, a dot when
 * changed, its summary and its on switch, which opens and closes the body. Open at first, so
 * its settings are in sight; without a clip it stays in place, disabled.
 * @param {HTMLElement} $parent
 * @param {EffectSlotOptions} options
 * @returns {{ el: HTMLElement, body: HTMLElement, destroy: () => void }} body: where the
 *   effect's settings go, the part that opens
 */
export function createEffectSlot($parent, options) {
  const { id, title, enabled, on, changed, summary } = options;
  const el = document.createElement('section');
  el.className = ['effect-slot', options.className].filter(Boolean).join(' ');
  el.setAttribute('aria-label', title);
  el.innerHTML = `
    <div class="effect-slot__header">
      <input type="checkbox" class="switch switch--lamp" data-ref="on" aria-label="${options.onLabel}"${options.onHint ? ` data-tooltip="${options.onHint}"` : ''}>
      <button type="button" class="effect-slot__toggle disclosure" data-ref="toggle" aria-controls="${id}-body">
        <span class="effect-slot__title">${title}</span>
        <span class="dot" data-ref="changed" role="img" aria-label="${LABEL.CHANGED}" hidden></span>
        <span class="effect-slot__summary" data-ref="summary"></span>
        ${disclosureChevron()}
      </button>
    </div>
    <div class="effect-slot__body reveal" id="${id}-body" data-ref="body"></div>
  `;
  $parent.append(el);

  const $ = (/** @type {string} */ ref) =>
    /** @type {HTMLElement} */ (el.querySelector(`[data-ref="${ref}"]`));
  const $toggle = $('toggle');
  const $on = /** @type {HTMLInputElement} */ ($('on'));
  const $body = $('body');
  $on.style.setProperty('--lamp-color', options.lampColor);

  // Opening and closing is the slot's own: it changes nothing of the clip, nor the other slots
  const disclosure = bindDisclosure($toggle, $body, { open: true });
  $on.addEventListener('change', options.onBypass);

  const dispose = effect(() => {
    const usable = enabled.get();
    el.classList.toggle('is-disabled', !usable);
    el.classList.toggle('is-off', !on.get());
    $on.disabled = !usable;
    $on.checked = on.get();
    $('changed').hidden = !changed.get();
    $('summary').textContent = usable ? summary.get() : '';
  });

  return {
    el,
    body: $body,
    destroy() {
      dispose();
      disclosure.destroy();
      $on.removeEventListener('change', options.onBypass);
      el.remove();
    }
  };
}
