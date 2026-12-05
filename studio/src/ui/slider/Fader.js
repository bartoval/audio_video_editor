// @ts-check

/** Shift slows a drag to a tenth, for fine settings */
const FINE = 0.1;
/** Within this share of the range from the origin, a drag rests on the origin */
const SNAP = 0.02;

/**
 * @typedef {Object} FaderOptions
 * @property {number} [origin] - the neutral value, where the fill starts and a double-click
 *   returns (default: the minimum), e.g. 0 for pan, 100 for a speed in percent
 * @property {HTMLElement} [$value] - the shown value: a click (or Enter) turns it into a field
 *   to type the value in
 * @property {(text: string) => number} [parse] - reads a typed value (default: a number, either
 *   decimal separator)
 * @property {boolean} [vertical] - stands up, its value rising upwards, as a mixer strip's
 * @property {Array<{ at: number, label: string }>} [scale] - standing, marks beside its bar, at
 *   values in its own units
 * @property {number} [channels] - standing, a level meter beside it, a bar per channel, on the
 *   bar's own axis: set with level()
 */

/**
 * A range input drawn as a mixer fader: a glass bar filled from its neutral value, with a lit
 * edge at the value. The input stays the control (keyboard, forms, `input` and `change` events);
 * the whole bar is its handle and a drag moves the value by how far the pointer travels, so
 * grabbing never makes it jump. Call sync() after setting the input's value in code.
 * @param {HTMLInputElement} $input
 * @param {FaderOptions} [options]
 */
export function createFader(
  $input,
  { origin, $value, parse = parseNumber, vertical = false, scale = [], channels = 0 } = {}
) {
  const min = () => Number($input.min || 0);
  const max = () => Number($input.max || 100);
  const step = () => Number($input.step || 1) || 1;
  const neutral = () => origin ?? min();
  /** Where a value sits along the bar, 0 to 1 */
  const at = (/** @type {number} */ value) =>
    max() > min() ? Math.min(1, Math.max(0, (value - min()) / (max() - min()))) : 0;

  const scaled = vertical && scale.length > 0;
  const metered = vertical && channels > 0;
  const $fader = document.createElement('span');
  $fader.className = [
    'fader',
    vertical && 'fader--vertical',
    scaled && 'fader--scaled',
    metered && 'fader--metered'
  ]
    .filter(Boolean)
    .join(' ');
  $fader.innerHTML =
    '<span class="fader__track surface surface--well"></span><span class="fader__fill"></span>' +
    '<span class="fader__origin"></span><span class="fader__edge"></span>' +
    (scaled
      ? `<span class="fader__scale" aria-hidden="true">${scale
          .map(
            mark => `<span class="fader__mark" style="--mark: ${at(mark.at)}">${mark.label}</span>`
          )
          .join('')}</span>`
      : '') +
    (metered
      ? `<span class="fader__meter" aria-hidden="true">${'<span class="fader__level surface surface--well"><span class="fader__level-fill"></span></span>'.repeat(channels)}</span>`
      : '');
  $input.replaceWith($fader);
  // First, so its states can light the parts after it
  $fader.prepend($input);
  $input.classList.add('fader__input');

  const $edge = /** @type {HTMLElement} */ ($fader.querySelector('.fader__edge'));

  const sync = () => {
    const value = Number($input.value);
    $fader.style.setProperty('--fader-value', String(at(value)));
    $fader.style.setProperty('--fader-span', String(Math.abs(at(value) - at(neutral()))));
    $fader.classList.toggle('is-at-origin', value === neutral());
  };

  /** Sets the value as the user's own: the input reports it like a native drag */
  const set = (/** @type {number} */ wanted, /** @type {boolean} */ commit) => {
    const before = Number($input.value);
    const value = Math.min(max(), Math.max(min(), Math.round(wanted / step()) * step()));
    $input.value = String(value);
    if (value === before) return;

    const crossed = Math.sign(before - neutral()) !== Math.sign(value - neutral());
    if (crossed) detent();
    sync();
    $input.dispatchEvent(new Event('input', { bubbles: true }));
    if (commit) $input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  /** The edge clicks as the value reaches or leaves the origin */
  const detent = () => {
    $edge.classList.remove('is-detent');
    void $edge.offsetWidth;
    $edge.classList.add('is-detent');
  };

  /** Where the pointer is along the bar, px: rightwards, or upwards when it stands */
  const along = (/** @type {PointerEvent} */ event) => (vertical ? -event.clientY : event.clientX);

  /** @type {{ id: number, at: number, value: number, fine: boolean, start: number } | null} */
  let drag = null;

  const onPointerDown = (/** @type {PointerEvent} */ event) => {
    if (event.button !== 0 || $input.disabled) return;
    // The native range would jump to the pointer; the drag below moves it instead
    event.preventDefault();
    $input.focus({ preventScroll: true });
    $input.setPointerCapture?.(event.pointerId);
    const value = Number($input.value);
    drag = { id: event.pointerId, at: along(event), value, fine: event.shiftKey, start: value };
    $fader.classList.add('is-dragging');
  };

  const onPointerMove = (/** @type {PointerEvent} */ event) => {
    if (!drag || event.pointerId !== drag.id) return;
    // Pressing or releasing Shift mid-drag starts again from here, so the value never leaps
    if (event.shiftKey !== drag.fine) {
      drag = { ...drag, at: along(event), value: Number($input.value), fine: event.shiftKey };
    }
    const length = (vertical ? $fader.clientHeight : $fader.clientWidth) || 1;
    const range = max() - min();
    let value = drag.value + ((along(event) - drag.at) / length) * range * (drag.fine ? FINE : 1);
    if (!drag.fine && Math.abs(value - neutral()) < range * SNAP) value = neutral();
    set(value, false);
  };

  const onPointerEnd = (/** @type {PointerEvent} */ event) => {
    if (!drag || event.pointerId !== drag.id) return;
    const moved = Number($input.value) !== drag.start;
    drag = null;
    $fader.classList.remove('is-dragging');
    if (moved) $input.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const onDoubleClick = () => {
    if (!$input.disabled) set(neutral(), true);
  };

  /** The shown value becomes a field; Enter or leaving it sets the value, Escape keeps it */
  const edit = () => {
    if (!$value || $input.disabled || !$value.isConnected) return;
    const $entry = document.createElement('input');
    $entry.type = 'text';
    $entry.className = 'fader__entry';
    $entry.inputMode = 'decimal';
    $entry.value = String($input.value);
    $entry.setAttribute('aria-label', $input.labels?.[0]?.textContent?.trim() || '');
    $value.replaceWith($entry);
    $entry.focus();
    $entry.select();

    let done = false;
    /** Typing ends: keep or drop the text; refocus the value only when the keyboard ended it */
    const finish = (/** @type {boolean} */ keep, /** @type {boolean} */ refocus) => {
      if (done) return;
      done = true;
      $entry.replaceWith($value);
      const typed = parse($entry.value);
      if (keep && Number.isFinite(typed)) set(typed, true);
      if (refocus) $value.focus();
    };
    $entry.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      // The field's own: Escape does not also put the tool down
      event.preventDefault();
      finish(event.key === 'Enter', true);
    });
    $entry.addEventListener('blur', () => finish(true, false));
  };

  const onValueKey = (/** @type {KeyboardEvent} */ event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    edit();
  };

  $input.addEventListener('input', sync);
  $input.addEventListener('pointerdown', onPointerDown);
  $input.addEventListener('pointermove', onPointerMove);
  $input.addEventListener('pointerup', onPointerEnd);
  $input.addEventListener('pointercancel', onPointerEnd);
  $input.addEventListener('dblclick', onDoubleClick);
  if ($value) {
    $value.classList.add('fader__value');
    $value.tabIndex = 0;
    $value.setAttribute('role', 'button');
    $value.addEventListener('click', edit);
    $value.addEventListener('keydown', onValueKey);
  }
  $edge.addEventListener('animationend', () => $edge.classList.remove('is-detent'));
  $fader.style.setProperty('--fader-origin', String(at(neutral())));
  sync();

  return {
    el: $fader,
    sync,
    /**
     * The level its meter shows, a value per channel in its own units; null: nothing heard
     * @param {Array<number | null>} values
     */
    level(values) {
      $fader.querySelectorAll('.fader__level').forEach(($level, index) => {
        const value = values[index] ?? null;
        /** @type {HTMLElement} */ ($level).style.setProperty(
          '--level',
          String(value === null ? 0 : at(value))
        );
        $level.classList.toggle('is-idle', value === null);
      });
    },
    /** What it sets is not heard (an effect turned off): drawn empty and faded, still settable */
    setBypassed(/** @type {boolean} */ bypassed) {
      $fader.classList.toggle('is-bypassed', bypassed);
    },
    destroy() {
      $input.removeEventListener('input', sync);
      $input.removeEventListener('pointerdown', onPointerDown);
      $input.removeEventListener('pointermove', onPointerMove);
      $input.removeEventListener('pointerup', onPointerEnd);
      $input.removeEventListener('pointercancel', onPointerEnd);
      $input.removeEventListener('dblclick', onDoubleClick);
      $value?.removeEventListener('click', edit);
      $value?.removeEventListener('keydown', onValueKey);
    }
  };
}

/**
 * A typed number: either decimal separator, a typographic minus, units after it ignored
 * @param {string} text
 */
const parseNumber = text => parseFloat(text.trim().replace(',', '.').replace('−', '-'));
