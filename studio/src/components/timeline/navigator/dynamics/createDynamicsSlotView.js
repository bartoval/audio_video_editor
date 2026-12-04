// @ts-check

import { effect } from '../../../../lib/signal';
import { LABEL } from '../../../../config/constants';
import { createFader, createMeter, createTabs, icon } from '../../../../ui';
import { POSITIONS, formatReduction, reductionShare, summarizeSlot } from './dynamicsRows';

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
  <div class="dynamics-field">
    <label class="dynamics-field__label" for="${id}-${name}" data-tooltip="${description}">
      ${label}<span class="dynamics-slot__dot" data-changed="${name}" role="img" aria-label="${LABEL.CHANGED}" hidden></span>
    </label>
    <input id="${id}-${name}" data-field="${name}" type="range" class="slider" min="0" max="0" step="1" value="0" disabled>
    <span class="dynamics-field__value" data-value="${name}"></span>
  </div>
`;

/**
 * One dynamics slot in the Inspector's effects (ADR 017), like the EQ's: a head with its name,
 * a dot when changed, a summary and its on switch; opened, its reduction now, its fields built
 * from the slot's table (some under Advanced) and Remove. Bypassed, it stays editable.
 * @param {HTMLElement} $parent
 * @param {DynamicsSlotViewOptions} options
 */
export function createDynamicsSlotView($parent, options) {
  const { rows, slot, changed, reduction, enabled, edited } = options;
  const { type, title, shown, advanced } = rows;
  const id = `dynamics-${type}`;
  const el = document.createElement('section');
  el.className = `dynamics-slot dynamics-slot--${type}`;
  el.setAttribute('aria-label', title);
  el.innerHTML = `
    <div class="dynamics-slot__header">
      <button type="button" class="dynamics-slot__toggle" data-ref="toggle" aria-expanded="false" aria-controls="${id}-body">
        <span class="dynamics-slot__chevron">${icon('chevron-right')}</span>
        <span class="dynamics-slot__title">${title}</span>
        <span class="dynamics-slot__dot" data-ref="changed" role="img" aria-label="${LABEL.CHANGED}" hidden></span>
        <span class="dynamics-slot__summary" data-ref="summary"></span>
      </button>
      <input type="checkbox" class="switch switch--lamp dynamics-slot__on" data-ref="on" aria-label="${LABEL.DYNAMICS_ON(title)}">
    </div>
    <div class="dynamics-slot__body reveal" id="${id}-body" data-ref="body" hidden>
      <div data-ref="place"></div>
      <div class="dynamics-field">
        <span class="dynamics-field__label">${LABEL.DYNAMICS_REDUCTION}</span>
        <span data-ref="meter"></span>
        <span class="dynamics-field__value" data-ref="reduction">${formatReduction(0)}</span>
      </div>
      ${shown.map(row => fieldMarkup(id, row)).join('')}
      ${
        advanced.length > 0
          ? `<details class="dynamics-slot__advanced">
              <summary class="dynamics-slot__advanced-toggle">${LABEL.DYNAMICS_ADVANCED}</summary>
              ${advanced.map(row => fieldMarkup(id, row)).join('')}
            </details>`
          : ''
      }
      <div class="dynamics-slot__actions">
        <button type="button" class="button button--sm button--ghost" data-ref="remove" data-tooltip="${LABEL.DYNAMICS_RESET_HINT}">${LABEL.DYNAMICS_RESET}</button>
      </div>
    </div>
  `;
  $parent.append(el);

  const $ = (/** @type {string} */ ref) =>
    /** @type {HTMLElement} */ (el.querySelector(`[data-ref="${ref}"]`));
  const $toggle = $('toggle');
  const $changed = $('changed');
  const $summary = $('summary');
  const $on = /** @type {HTMLInputElement} */ ($('on'));
  const $body = $('body');
  const $reduction = $('reduction');
  const $remove = /** @type {HTMLButtonElement} */ ($('remove'));
  // Gain taken away fills from the right, in the dynamics' colour: never read as a level
  const meter = createMeter({ label: LABEL.DYNAMICS_REDUCTION, fromEnd: true });
  $('meter').replaceWith(meter.el);

  // The compressor goes after the EQ or before it
  const place =
    type === 'compressor'
      ? createTabs({
          tabs: Object.entries(LABEL.DYNAMICS_PLACES).map(([tab, label]) => ({ id: tab, label })),
          active: slot.peek().place,
          label: LABEL.DYNAMICS_PLACE,
          className: 'dynamics-slot__place tabs--keys',
          onSelect: options.onPlace
        })
      : null;
  if (place) {
    const $row = document.createElement('div');
    $row.className = 'dynamics-field';
    $row.innerHTML = `<span class="dynamics-field__label">${LABEL.DYNAMICS_PLACE}</span>`;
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

  // Opening and closing is the view's own: it changes nothing of the clip, nor the other slots
  const handleToggle = () => {
    const open = $toggle.getAttribute('aria-expanded') !== 'true';
    $toggle.setAttribute('aria-expanded', String(open));
    el.classList.toggle('is-open', open);
    $body.hidden = !open;
  };

  $toggle.addEventListener('click', handleToggle);
  $on.addEventListener('change', options.onBypass);
  $remove.addEventListener('click', options.onRemove);

  const disposers = [
    effect(() => {
      const on = enabled.get();
      const current = slot.get();
      const marked = changed.get();
      el.classList.toggle('is-disabled', !on);
      el.classList.toggle('is-off', !current.on);
      $on.disabled = !on;
      $on.checked = current.on;
      $changed.hidden = !marked.slot;
      $remove.disabled = !on || !edited.get();
      place?.select(current.place);
      fields.forEach(({ row, $input, $value, $dot, fader }) => {
        $input.disabled = !on;
        $input.value = String(row.position(current[row.name]));
        $value.textContent = row.format(current[row.name]);
        $dot.hidden = !marked[row.name];
        fader.sync();
      });
    }),
    // What it takes away now: the meter, and the compressor's summary
    effect(() => {
      const on = enabled.get();
      const current = slot.get();
      const now = current.on ? reduction.get() : null;
      $summary.textContent = on ? summarizeSlot(type, current, now) : '';
      meter.set(reductionShare(now), now === null ? '' : formatReduction(now));
      $reduction.textContent = formatReduction(now ?? 0);
    })
  ];

  return {
    el,
    destroy() {
      disposers.forEach(dispose => dispose());
      $toggle.removeEventListener('click', handleToggle);
      $on.removeEventListener('change', options.onBypass);
      $remove.removeEventListener('click', options.onRemove);
      fields.forEach(({ $input, fader, onInput, onKey }) => {
        $input.removeEventListener('input', onInput);
        $input.removeEventListener('keydown', onKey);
        fader.destroy();
      });
      place?.destroy();
      el.remove();
    }
  };
}
