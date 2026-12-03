// @ts-check

import { effect } from '../../../../lib/signal';
import { LABEL } from '../../../../config/constants';
import { createEqGraph } from './createEqGraph';
import { createEqBandFields } from './createEqBandFields';

/**
 * @typedef {import('../../../../project/eq').Eq} Eq
 *
 * @typedef {import('./createEqGraph').EqGraphOptions
 *   & import('./createEqBandFields').EqBandFieldsOptions
 *   & {
 *     edited: import('../../../../lib/signal').ReadonlySignal<boolean>,
 *     onBypass: () => void,
 *     onReset: () => void
 *   }} EqViewOptions - `edited`: the clip has an EQ of its own, Reset can take it away
 */

/**
 * The clip's EQ in the Inspector: Bypass and Reset, the curve, the selected band's values.
 * Without a clip it stays in place, disabled, so nothing moves.
 * @param {HTMLElement} $parent
 * @param {EqViewOptions} options
 */
export function createEqView($parent, options) {
  const { eq, edited, enabled } = options;
  const el = document.createElement('section');
  el.className = 'eq inspector-section';
  el.setAttribute('aria-label', LABEL.EQ_TITLE);
  el.innerHTML = `
    <div class="eq__header">
      <span class="eq__title">${LABEL.EQ_TITLE}</span>
      <div class="eq__actions">
        <button type="button" class="button button--sm" data-ref="bypass" aria-pressed="false">${LABEL.EQ_BYPASS}</button>
        <button type="button" class="button button--sm button--ghost" data-ref="reset">${LABEL.EQ_RESET}</button>
      </div>
    </div>
  `;
  $parent.append(el);

  const $bypass = /** @type {HTMLButtonElement} */ (el.querySelector('[data-ref="bypass"]'));
  const $reset = /** @type {HTMLButtonElement} */ (el.querySelector('[data-ref="reset"]'));
  const graph = createEqGraph(el, options);
  const fields = createEqBandFields(el, options);

  $bypass.addEventListener('click', options.onBypass);
  $reset.addEventListener('click', options.onReset);

  const dispose = effect(() => {
    const on = enabled.get();
    el.classList.toggle('is-disabled', !on);
    $bypass.disabled = !on;
    $bypass.setAttribute('aria-pressed', String(!eq.get().on));
    $reset.disabled = !on || !edited.get();
  });

  return {
    el,
    destroy() {
      dispose();
      graph.destroy();
      fields.destroy();
      el.remove();
    }
  };
}
