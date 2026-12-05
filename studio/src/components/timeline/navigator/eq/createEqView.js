// @ts-check

import { computed, effect } from '../../../../lib/signal';
import { LABEL } from '../../../../config/constants';
import { hasGain, isCut } from '../../../../project/eq';
import { createEffectSlot } from '../effectSlot/createEffectSlot';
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
 *     onBypass: () => void,
 *     onReset: () => void
 *   }} EqViewOptions - `edited`: the clip has an EQ of its own, Reset can take it away;
 *   `changed`: the EQ is not the project's, a change not applied yet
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
 * The clip's EQ in the Inspector, in its effect slot (ADR 017): opened, Reset, the curve and
 * the selected band's values
 * @param {HTMLElement} $parent
 * @param {EqViewOptions} options
 */
export function createEqView($parent, options) {
  const { eq, edited, changed, enabled } = options;
  const slot = createEffectSlot($parent, {
    id: 'eq',
    title: LABEL.EQ_TITLE,
    onLabel: LABEL.EQ_ON,
    onHint: LABEL.EQ_ON_HINT,
    lampColor: 'var(--fn-eq)',
    className: 'eq',
    enabled,
    on: computed(() => eq.get().on),
    changed,
    summary: computed(() => summarizeEq(eq.get())),
    onBypass: options.onBypass
  });
  const $actions = document.createElement('div');
  $actions.className = 'eq__actions';
  $actions.innerHTML = `<button type="button" class="button button--sm button--ghost" data-ref="reset">${LABEL.EQ_RESET}</button>`;
  slot.body.append($actions);
  const $reset = /** @type {HTMLButtonElement} */ ($actions.firstElementChild);
  const graph = createEqGraph(slot.body, options);
  const fields = createEqBandFields(slot.body, options);

  $reset.addEventListener('click', options.onReset);
  const dispose = effect(() => {
    $reset.disabled = !enabled.get() || !edited.get();
  });

  return {
    el: slot.el,
    destroy() {
      dispose();
      $reset.removeEventListener('click', options.onReset);
      graph.destroy();
      fields.destroy();
      slot.destroy();
    }
  };
}
