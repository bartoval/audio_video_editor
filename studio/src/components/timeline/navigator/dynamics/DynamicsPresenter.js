// @ts-check

import { computed } from '../../../../lib/signal';
import { DYNAMICS_SLOTS } from './dynamicsRows';
import { createDynamicsSlotView } from './createDynamicsSlotView';

/**
 * @typedef {import('./dynamicsRows').SlotType} SlotType
 * @typedef {import('./dynamicsRows').Slots} Slots
 * @typedef {import('./dynamicsRows').Reduction} Reduction
 * @typedef {import('../../../../lib/signal').ReadonlySignal<any>} AnySignal
 *
 * @typedef {Object} DynamicsInputs
 * @property {import('../../../../lib/signal').ReadonlySignal<string | null>} clipId - the
 *   selected clip, null for none
 * @property {import('../../../../lib/signal').ReadonlySignal<Slots>} slots - its slots with
 *   the Inspector's draft over them; null: the clip has none
 * @property {import('../../../../lib/signal').ReadonlySignal<Slots>} committed - its slots
 *   as the project has them
 * @property {import('../../../../lib/signal').ReadonlySignal<Reduction | null>} reduction -
 *   what each slot takes away now, dB; null while nothing plays
 * @property {(type: SlotType, value: any) => void} onChange - a slot's new value for the
 *   draft, null to take it off the clip
 * @property {import('../../../../lib/signal').ReadonlySignal<string | null>} opened - the
 *   Inspector's open slot: one at a time (ADR 017)
 * @property {(slot: string | null) => void} onOpen - open a slot, or none
 */

/**
 * Two values of a slot are the same: plain data, as the project keeps it
 * @param {unknown} a
 * @param {unknown} b
 */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * The clip's gate, compressor and de-esser in the Inspector (ADR 017, ADR 024). A clip without
 * a slot shows a new one, off: switching it on or moving a field gives the clip one, Remove
 * takes it away. Every change goes to the Inspector's draft, heard at once and kept by Apply
 * changes; the engine glides through on/off, place and makeup, so nothing here ramps.
 */
export default class DynamicsPresenter {
  /** @type {Array<ReturnType<typeof createDynamicsSlotView>>} */
  #views;

  /**
   * @param {Record<SlotType, HTMLElement>} $hosts - where each slot goes
   * @param {DynamicsInputs} inputs
   */
  constructor($hosts, inputs) {
    const { clipId, slots, committed, reduction, onChange, opened, onOpen } = inputs;
    const enabled = computed(() => clipId.get() !== null);

    this.#views = DYNAMICS_SLOTS.map(rows => {
      const { type, create } = rows;
      const fresh = () => ({ ...create(), on: false });
      /** @type {AnySignal} */
      const slot = computed(() => slots.get()[type] ?? fresh());
      const changed = computed(() => {
        const draft = slots.get()[type];
        const kept = committed.get()[type];
        if (same(draft, kept)) return { slot: false };

        const before = /** @type {Record<string, unknown>} */ (kept ?? fresh());
        const after = /** @type {Record<string, unknown>} */ (draft ?? fresh());
        return {
          slot: true,
          ...Object.fromEntries(
            Object.keys(after).map(name => [name, after[name] !== before[name]])
          )
        };
      });
      /** @param {Record<string, unknown>} fields */
      const edit = fields => onChange(type, { ...slot.peek(), ...fields });

      return createDynamicsSlotView($hosts[type], {
        rows,
        slot,
        changed,
        reduction: computed(() => reduction.get()?.[type] ?? null),
        enabled,
        open: computed(() => opened.get() === type),
        onToggle: () => onOpen(opened.peek() === type ? null : type),
        edited: computed(() => slots.get()[type] !== null),
        onBypass: () => edit({ on: !slot.peek().on }),
        onField: (name, value) => edit({ [name]: value }),
        onPlace: place => edit({ place }),
        onRemove: () => onChange(type, null)
      });
    });
  }

  destroy() {
    this.#views.forEach(view => view.destroy());
  }
}
