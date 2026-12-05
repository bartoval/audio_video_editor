// @ts-check

import { computed, effect } from '../../../../lib/signal';
import { LABEL } from '../../../../config/constants';
import {
  bindDisclosure,
  createFader,
  createMeter,
  createTabs,
  disclosureChevron
} from '../../../../ui';
import { createEffectSlot } from '../effectSlot/createEffectSlot';
import { POSITIONS, reductionShare, summarizeSlot } from './dynamicsRows';
import { formatDb } from '../../../../lib/utils/format';

/**
 * @typedef {import('./dynamicsRows').SlotRows} SlotRows
 * @typedef {import('./dynamicsRows').FieldRow} FieldRow
 * @typedef {import('../../../../lib/signal').ReadonlySignal<any>} AnySignal
 *
 * @typedef {Object} DynamicsSlotViewOptions
 * @property {SlotRows} rows
 * @property {AnySignal} slot - the slot as shown: the draft's, else the project's, else a new
 *   one, off
 * @property {import('../../../../lib/signal').ReadonlySignal<Record<string, boolean>>} changed
 *   - which fields are not the project's; `slot`: anything of it
 * @property {import('../../../../lib/signal').ReadonlySignal<number | null>} reduction - dB
 *   taken away now; null while nothing plays
 * @property {import('../../../../lib/signal').ReadonlySignal<boolean>} enabled - a clip is
 *   selected
 * @property {import('../../../../lib/signal').ReadonlySignal<boolean>} edited - the clip has
 *   this slot: Remove can take it away
 * @property {() => void} onBypass
 * @property {(name: string, value: number) => void} onField
 * @property {(place: string) => void} onPlace
 * @property {() => void} onRemove
 */

/** Arrow keys and which way each moves a fader */
const ARROWS = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 };

/**
 * A field's row: its name (what it does on hover), its fader, its value
 * @param {string} id
 * @param {FieldRow} row
 */
const fieldMarkup = (id, { name, label, description }) => `
  <div class="setting">
    <label class="setting__label" for="${id}-${name}" data-tooltip="${description}">
      ${label}<span class="dot" data-changed="${name}" role="img" aria-label="${LABEL.CHANGED}" hidden></span>
    </label>
    <input id="${id}-${name}" data-field="${name}" type="range" class="slider" min="0" max="0" step="1" value="0" disabled>
    <span class="setting__value" data-value="${name}"></span>
  </div>
`;

/**
 * One of the clip's dynamics in the Inspector, in its effect slot (ADR 017): opened, its
 * reduction now, its fields built from the slot's table (some under Advanced) and Remove
 * @param {HTMLElement} $parent
 * @param {DynamicsSlotViewOptions} options
 */
export function createDynamicsSlotView($parent, options) {
  const { rows, slot, changed, reduction, enabled, edited } = options;
  const { type, title, shown, advanced } = rows;
  const id = `dynamics-${type}`;
  const effectSlot = createEffectSlot($parent, {
    id,
    title,
    onLabel: LABEL.DYNAMICS_ON(title),
    onHint: LABEL.DYNAMICS_ON_HINT(title),
    lampColor: 'var(--dynamics-color)',
    className: `dynamics-slot dynamics-slot--${type}`,
    enabled,
    on: computed(() => slot.get().on),
    changed: computed(() => Boolean(changed.get().slot)),
    // What it takes away now: the compressor's summary says it
    summary: computed(() => {
      const current = slot.get();
      return summarizeSlot(type, current, current.on ? reduction.get() : null);
    }),
    onBypass: options.onBypass
  });
  const el = effectSlot.el;
  effectSlot.body.innerHTML = `
    <div data-ref="place"></div>
    <div class="setting">
      <span class="setting__label">${LABEL.DYNAMICS_REDUCTION}</span>
      <span data-ref="meter"></span>
      <span class="setting__value" data-ref="reduction">${formatDb(0)}</span>
    </div>
    ${shown.map(row => fieldMarkup(id, row)).join('')}
    ${
      advanced.length > 0
        ? `<button type="button" class="dynamics-slot__advanced-toggle disclosure" data-ref="advancedToggle" aria-controls="${id}-advanced">
            ${disclosureChevron()}${LABEL.DYNAMICS_ADVANCED}
          </button>
          <div class="reveal" id="${id}-advanced" data-ref="advanced">
            ${advanced.map(row => fieldMarkup(id, row)).join('')}
          </div>`
        : ''
    }
    <div class="dynamics-slot__actions">
      <button type="button" class="button button--sm button--ghost" data-ref="remove" data-tooltip="${LABEL.DYNAMICS_RESET_HINT(title)}">${LABEL.DYNAMICS_RESET}</button>
    </div>
  `;

  const $ = (/** @type {string} */ ref) =>
    /** @type {HTMLElement} */ (el.querySelector(`[data-ref="${ref}"]`));
  const $reduction = $('reduction');
  // The rarely set fields, closed at first
  const advancedPart =
    advanced.length > 0 ? bindDisclosure($('advancedToggle'), $('advanced')) : null;
  const $remove = /** @type {HTMLButtonElement} */ ($('remove'));
  // Gain taken away fills from the right, in the dynamics' colour: never read as a level
  const meter = createMeter({ label: LABEL.DYNAMICS_REDUCTION, fromEnd: true });
  $('meter').replaceWith(meter.el);

  // The compressor goes after the EQ or before it
  const place =
    type === 'compressor'
      ? createTabs({
          tabs: Object.entries(LABEL.DYNAMICS_PLACES).map(([tab, label]) => ({
            id: tab,
            label,
            tooltip: LABEL.DYNAMICS_PLACE_HINTS[/** @type {'afterEq' | 'beforeEq'} */ (tab)]
          })),
          active: slot.peek().place,
          label: LABEL.DYNAMICS_PLACE,
          className: 'dynamics-slot__place tabs--keys',
          onSelect: options.onPlace
        })
      : null;
  if (place) {
    const $row = document.createElement('div');
    $row.className = 'setting';
    $row.innerHTML = `<span class="setting__label">${LABEL.DYNAMICS_PLACE}</span>`;
    $row.append(place.el);
    $('place').replaceWith($row);
  } else {
    $('place').remove();
  }

  const fields = [...shown, ...advanced].map(row => {
    const $input = /** @type {HTMLInputElement} */ (el.querySelector(`[data-field="${row.name}"]`));
    const $value = /** @type {HTMLElement} */ (el.querySelector(`[data-value="${row.name}"]`));
    const $dot = /** @type {HTMLElement} */ (el.querySelector(`[data-changed="${row.name}"]`));
    $input.max = String(POSITIONS);
    const fader = createFader($input, { origin: row.origin, $value, parse: row.parse });
    // Heard while it moves: the engine glides to each value
    const onInput = () => options.onField(row.name, row.value(Number($input.value)));
    // A native step can be finer than the field's values: an arrow goes to the next value
    const onKey = (/** @type {KeyboardEvent} */ event) => {
      const direction = ARROWS[/** @type {keyof typeof ARROWS} */ (event.key)];
      if (!direction) return;
      event.preventDefault();
      const from = Number($input.value);
      const to = row.next(from, /** @type {1 | -1} */ (direction));
      if (to === from) return;
      $input.value = String(to);
      $input.dispatchEvent(new Event('input', { bubbles: true }));
      $input.dispatchEvent(new Event('change', { bubbles: true }));
    };
    $input.addEventListener('input', onInput);
    $input.addEventListener('keydown', onKey);

    return { row, $input, $value, $dot, fader, onInput, onKey };
  });

  $remove.addEventListener('click', options.onRemove);

  const disposers = [
    effect(() => {
      const on = enabled.get();
      const current = slot.get();
      const marked = changed.get();
      $remove.disabled = !on || !edited.get();
      place?.select(current.place);
      fields.forEach(({ row, $input, $value, $dot, fader }) => {
        $input.disabled = !on;
        $input.value = String(row.position(current[row.name]));
        $value.textContent = row.format(current[row.name]);
        $dot.hidden = !marked[row.name];
        fader.setBypassed(!current.on);
        fader.sync();
      });
    }),
    // What it takes away now
    effect(() => {
      const now = slot.get().on ? reduction.get() : null;
      meter.set(reductionShare(now), now === null ? '' : formatDb(now));
      $reduction.textContent = formatDb(now ?? 0);
    })
  ];

  return {
    el,
    destroy() {
      disposers.forEach(dispose => dispose());
      $remove.removeEventListener('click', options.onRemove);
      fields.forEach(({ $input, fader, onInput, onKey }) => {
        $input.removeEventListener('input', onInput);
        $input.removeEventListener('keydown', onKey);
        fader.destroy();
      });
      place?.destroy();
      advancedPart?.destroy();
      effectSlot.destroy();
    }
  };
}
