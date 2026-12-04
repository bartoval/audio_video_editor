// @ts-check

import { effect } from '../../../../lib/signal';
import { LABEL } from '../../../../config/constants';
import { hasGain, isCut } from '../../../../project/eq';
import { icon } from '../../../../ui';
import { createEqGraph } from './createEqGraph';
import { createEqBandFields } from './createEqBandFields';

/**
 * @typedef {import('../../../../project/eq').Eq} Eq
 *
 * @typedef {import('./createEqGraph').EqGraphOptions
 *   & import('./createEqBandFields').EqBandFieldsOptions
 *   & {
 *     edited: import('../../../../lib/signal').ReadonlySignal<boolean>,
 *     changed: import('../../../../lib/signal').ReadonlySignal<boolean>,
 *     open: import('../../../../lib/signal').ReadonlySignal<boolean>,
 *     onToggle: () => void,
 *     onBypass: () => void,
 *     onReset: () => void
 *   }} EqViewOptions - `edited`: the clip has an EQ of its own, Reset can take it away;
 *   `changed`: the EQ is not the project's, a change not applied yet; `open`: its body shows
 *   (one slot open at a time, ADR 017)
 */

/**
 * What the EQ does, in a few words, for its slot when closed: off, flat, or how many bands
 * shape the sound
 * @param {Eq} eq
 */
export const summarizeEq = ({ on, bands }) => {
  if (!on) return LABEL.EQ_SUMMARY_OFF;

  const shaping = bands.filter(
    band =>
      band.on &&
      (isCut(band.type) || band.type === 'notch' || (hasGain(band.type) && band.gain !== 0))
  ).length;

  return shaping === 0 ? LABEL.EQ_SUMMARY_FLAT : LABEL.EQ_SUMMARY_BANDS(shaping);
};

/**
 * The clip's EQ in the Inspector, as an effect slot (ADR 017): a head with its name, a dot
 * when changed, a summary and its on switch; opened (closed at first, so the Inspector reads
 * at a glance), Reset, the curve and the selected band's values. Without a clip it stays in place, disabled, so nothing moves.
 * @param {HTMLElement} $parent
 * @param {EqViewOptions} options
 */
export function createEqView($parent, options) {
  const { eq, edited, changed, enabled, open } = options;
  const el = document.createElement('section');
  el.className = 'eq';
  el.setAttribute('aria-label', LABEL.EQ_TITLE);
  el.innerHTML = `
    <div class="eq__header">
      <button type="button" class="eq__toggle" data-ref="toggle" aria-expanded="false" aria-controls="eq-body">
        <span class="eq__chevron">${icon('chevron-right')}</span>
        <span class="eq__title">${LABEL.EQ_TITLE}</span>
        <span class="eq__changed" data-ref="changed" role="img" aria-label="${LABEL.CHANGED}" hidden></span>
        <span class="eq__summary" data-ref="summary"></span>
      </button>
      <input type="checkbox" class="switch switch--lamp eq__on" data-ref="on" aria-label="${LABEL.EQ_ON}">
    </div>
    <div class="eq__body reveal" id="eq-body" data-ref="body" hidden>
      <div class="eq__actions">
        <button type="button" class="button button--sm button--ghost" data-ref="reset">${LABEL.EQ_RESET}</button>
      </div>
    </div>
  `;
  $parent.append(el);

  const $toggle = /** @type {HTMLButtonElement} */ (el.querySelector('[data-ref="toggle"]'));
  const $changed = /** @type {HTMLElement} */ (el.querySelector('[data-ref="changed"]'));
  const $summary = /** @type {HTMLElement} */ (el.querySelector('[data-ref="summary"]'));
  const $on = /** @type {HTMLInputElement} */ (el.querySelector('[data-ref="on"]'));
  const $body = /** @type {HTMLElement} */ (el.querySelector('[data-ref="body"]'));
  const $reset = /** @type {HTMLButtonElement} */ (el.querySelector('[data-ref="reset"]'));
  const graph = createEqGraph($body, options);
  const fields = createEqBandFields($body, options);

  $toggle.addEventListener('click', options.onToggle);
  $on.addEventListener('change', options.onBypass);
  $reset.addEventListener('click', options.onReset);

  const disposeOpen = effect(() => {
    const opened = open.get();
    $toggle.setAttribute('aria-expanded', String(opened));
    el.classList.toggle('is-open', opened);
    $body.hidden = !opened;
  });
  const dispose = effect(() => {
    const on = enabled.get();
    const current = eq.get();
    el.classList.toggle('is-disabled', !on);
    $on.disabled = !on;
    $on.checked = current.on;
    $summary.textContent = on ? summarizeEq(current) : '';
    $changed.hidden = !changed.get();
    $reset.disabled = !on || !edited.get();
  });

  return {
    el,
    destroy() {
      dispose();
      disposeOpen();
      $toggle.removeEventListener('click', options.onToggle);
      $on.removeEventListener('change', options.onBypass);
      $reset.removeEventListener('click', options.onReset);
      graph.destroy();
      fields.destroy();
      el.remove();
    }
  };
}
