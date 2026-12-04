// @ts-check

/**
 * @typedef {Object} FaderOptions
 * @property {number} [origin] - the neutral value, where the fill starts (default: the minimum),
 *   e.g. 0 for pan, 100 for a speed in percent
 * @property {number} [ticks] - marks along the scale, evenly spaced (default 10)
 */

/**
 * A range input drawn as a mixer fader: a cap on a scale, filled from its neutral value. The
 * input stays the control, read and set as usual; call sync() after setting its value in code.
 * @param {HTMLInputElement} $input
 * @param {FaderOptions} [options]
 */
export function createFader($input, { origin, ticks = 10 } = {}) {
  /** Where a value sits along the slider, 0 to 1 */
  const at = (/** @type {number} */ value) => {
    const min = Number($input.min || 0);
    const max = Number($input.max || 100);

    return max > min ? Math.min(1, Math.max(0, (value - min) / (max - min))) : 0;
  };
  const sync = () => $input.style.setProperty('--slider-value', String(at(Number($input.value))));

  $input.classList.add('slider--fader');
  $input.style.setProperty('--slider-ticks', String(ticks));
  $input.style.setProperty('--slider-origin', String(at(origin ?? Number($input.min || 0))));
  $input.addEventListener('input', sync);
  sync();

  return {
    sync,
    destroy() {
      $input.removeEventListener('input', sync);
    }
  };
}
