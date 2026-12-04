// @ts-check

/**
 * @typedef {Object} MeterOptions
 * @property {string} label - its accessible name
 * @property {boolean} [fromEnd] - fills from the right: something taken away, like a gain
 *   reduction, against a level that fills from the left
 */

/**
 * A level shown as a bar in a groove, read at display rate: its colour is --meter-color, the
 * role of what it measures (a level, a reduction)
 * @param {MeterOptions} options
 */
export function createMeter({ label, fromEnd = false }) {
  const el = document.createElement('span');
  el.className = `meter surface surface--well${fromEnd ? ' meter--from-end' : ''}`;
  el.setAttribute('role', 'meter');
  el.setAttribute('aria-label', label);
  el.setAttribute('aria-valuemin', '0');
  el.setAttribute('aria-valuemax', '1');
  el.innerHTML = '<span class="meter__fill"></span>';

  return {
    el,
    /**
     * @param {number | null} share - how full, 0 to 1; null: nothing to show
     * @param {string} [text] - the value in words, for assistive technology
     */
    set(share, text = '') {
      const value = share === null ? 0 : Math.min(1, Math.max(0, share));
      el.style.setProperty('--meter-value', String(value));
      el.classList.toggle('is-idle', share === null);
      el.setAttribute('aria-valuenow', String(value));
      if (text) el.setAttribute('aria-valuetext', text);
      else el.removeAttribute('aria-valuetext');
    }
  };
}
