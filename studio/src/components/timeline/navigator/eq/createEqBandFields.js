// @ts-check

import { effect } from '../../../../lib/signal';
import { EQ_BAND_TYPES, EQ_LIMITS, EQ_SLOPES, hasGain, hasQ, isCut } from '../../../../project/eq';
import { LABEL } from '../../../../config/constants';
import { icon, startDrag } from '../../../../ui';

/**
 * @typedef {import('../../../../project/eq').Eq} Eq
 * @typedef {import('../../../../project/eq').EqBand} EqBand
 * @typedef {import('../../../../project/eq').EqBandType} EqBandType
 *
 * @typedef {Object} EqBandFieldsOptions
 * @property {import('../../../../lib/signal').ReadonlySignal<Eq>} eq
 * @property {import('../../../../lib/signal').ReadonlySignal<boolean>} enabled - a clip is selected
 * @property {import('../../../../lib/signal').ReadonlySignal<number | null>} selected
 * @property {(index: number, fields: Partial<EqBand>) => void} onBandChange - a value typed
 * @property {() => void} onBandCommit - the field left
 * @property {(index: number) => void} onBandToggle
 * @property {(index: number, type: EqBandType) => void} onBandType
 * @property {(index: number) => void} onRemoveBand
 * @property {(index: number | null) => void} onListen - hear only the band while held
 */

/** @typedef {'frequency' | 'gain' | 'q'} NumberField */

/**
 * @param {NumberField} ref
 * @param {string} label
 * @param {string} unit
 * @param {{ min: number, max: number, step: number }} range
 */
const numberField = (ref, label, unit, { min, max, step }) => `
  <label class="eq__field">
    <span class="eq__field-label">${label}</span>
    <span class="field field--sm">
      <input data-ref="${ref}" type="number" class="input" min="${min}" max="${max}" step="${step}">
      ${unit ? `<span class="field__unit">${unit}</span>` : ''}
    </span>
  </label>
`;

/**
 * The selected band's type, frequency, gain, Q and (a cut's) slope, its switch, Listen and
 * Remove. Without a selected band they stay in place, empty and disabled, so nothing below
 * them moves.
 * @param {HTMLElement} $parent
 * @param {EqBandFieldsOptions} options
 */
export function createEqBandFields($parent, options) {
  const { eq, enabled, selected } = options;
  const el = document.createElement('div');
  el.className = 'eq__band';
  el.innerHTML = `
    <label class="eq__field">
      <span class="eq__field-label">${LABEL.EQ_TYPE}</span>
      <select data-ref="type" class="select select--sm">
        ${EQ_BAND_TYPES.map(type => `<option value="${type}">${LABEL.EQ_TYPES[type]}</option>`).join('')}
      </select>
    </label>
    ${numberField('frequency', LABEL.EQ_FREQUENCY, 'Hz', { min: EQ_LIMITS.MIN_FREQUENCY, max: EQ_LIMITS.MAX_FREQUENCY, step: 1 })}
    ${numberField('gain', LABEL.EQ_GAIN, 'dB', { min: EQ_LIMITS.MIN_GAIN, max: EQ_LIMITS.MAX_GAIN, step: 0.1 })}
    ${numberField('q', LABEL.EQ_Q, '', { min: EQ_LIMITS.MIN_Q, max: EQ_LIMITS.MAX_Q, step: 0.1 })}
    <label class="eq__field">
      <span class="eq__field-label">${LABEL.EQ_SLOPE}</span>
      <select data-ref="slope" class="select select--sm">
        ${EQ_SLOPES.map(slope => `<option value="${slope}">${slope} ${LABEL.EQ_SLOPE_UNIT}</option>`).join('')}
      </select>
    </label>
    <div class="eq__band-actions">
      <input type="checkbox" class="switch switch--lamp eq__band-lamp" data-ref="bandOn" aria-label="${LABEL.EQ_BAND_ON}" data-tooltip="${LABEL.EQ_BAND_ON}">
      <button type="button" class="button button--sm" data-ref="listen" data-tooltip="${LABEL.EQ_LISTEN_HINT}">${LABEL.EQ_LISTEN}</button>
      <button type="button" class="button button--sm button--icon button--ghost eq__remove-band" data-ref="removeBand" aria-label="${LABEL.EQ_REMOVE_BAND}" data-tooltip="${LABEL.EQ_REMOVE_BAND}">${icon('trash', { size: 'sm' })}</button>
    </div>
  `;
  $parent.append(el);

  const ref = (/** @type {string} */ name) =>
    /** @type {HTMLElement} */ (el.querySelector(`[data-ref="${name}"]`));
  const $type = /** @type {HTMLSelectElement} */ (ref('type'));
  const $slope = /** @type {HTMLSelectElement} */ (ref('slope'));
  const $bandOn = /** @type {HTMLInputElement} */ (ref('bandOn'));
  const $listen = /** @type {HTMLButtonElement} */ (ref('listen'));
  const $removeBand = /** @type {HTMLButtonElement} */ (ref('removeBand'));
  /** @type {Record<NumberField, HTMLInputElement>} */
  const $numbers = {
    frequency: /** @type {HTMLInputElement} */ (ref('frequency')),
    gain: /** @type {HTMLInputElement} */ (ref('gain')),
    q: /** @type {HTMLInputElement} */ (ref('q'))
  };

  /** @param {(index: number) => void} action */
  const onSelected = action => () => {
    const index = selected.peek();
    if (index !== null) action(index);
  };

  // Typing is heard; leaving the field keeps it
  for (const [field, $input] of Object.entries($numbers)) {
    $input.addEventListener('input', () => {
      const value = Number($input.value);
      if ($input.value === '' || !Number.isFinite(value)) return;
      onSelected(index => options.onBandChange(index, { [field]: value }))();
    });
    $input.addEventListener('change', () => options.onBandCommit());
  }
  $type.addEventListener(
    'change',
    onSelected(index => options.onBandType(index, /** @type {EqBandType} */ ($type.value)))
  );
  $slope.addEventListener(
    'change',
    onSelected(index => {
      options.onBandChange(index, { slope: /** @type {EqBand['slope']} */ (Number($slope.value)) });
      options.onBandCommit();
    })
  );
  $bandOn.addEventListener('change', onSelected(options.onBandToggle));
  $removeBand.addEventListener('click', onSelected(options.onRemoveBand));
  // Listen while the button is held
  $listen.addEventListener('pointerdown', event => {
    const index = selected.peek();
    if (index === null) return;
    options.onListen(index);
    startDrag(event, { onEnd: () => options.onListen(null) });
  });

  const dispose = effect(() => {
    const index = selected.get();
    const current = eq.get();
    const band = index === null || !enabled.get() ? null : current.bands[index];

    $type.disabled = !band;
    $bandOn.disabled = !band;
    $listen.disabled = !band;
    $removeBand.disabled = !band || current.bands.length <= 1;
    $type.value = band?.type ?? '';
    // Only a cut has a slope
    $slope.disabled = !band || !isCut(band.type);
    $slope.value = band && isCut(band.type) ? String(band.slope ?? 12) : '';
    $bandOn.checked = band?.on ?? false;
    $numbers.frequency.disabled = !band;
    $numbers.gain.disabled = !band || !hasGain(band.type);
    $numbers.q.disabled = !band || !hasQ(band.type);
    // A value being typed is left alone
    for (const [field, $input] of Object.entries($numbers)) {
      if (document.activeElement !== $input) {
        $input.value = band ? String(band[/** @type {NumberField} */ (field)]) : '';
      }
    }
  });

  return {
    destroy() {
      dispose();
      el.remove();
    }
  };
}
