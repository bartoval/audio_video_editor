// @ts-check

import { icon } from '../icon/Icon';

/** The chevron of a disclosure: it turns while its button is expanded (disclosure.css) */
export const disclosureChevron = () =>
  `<span class="disclosure__chevron">${icon('chevron-right')}</span>`;

/**
 * Opens and closes a part from its button: aria-expanded on the button, hidden on the part
 * (give the part .reveal for ui/reveal's motion). It changes nothing else.
 * @param {HTMLElement} $toggle - a .disclosure button whose aria-controls names the part
 * @param {HTMLElement} $part
 * @param {{ open?: boolean }} [options] - open at first
 * @returns {{ destroy: () => void }}
 */
export function bindDisclosure($toggle, $part, { open = false } = {}) {
  const setOpen = (/** @type {boolean} */ value) => {
    $toggle.setAttribute('aria-expanded', String(value));
    $part.hidden = !value;
  };
  const handleClick = () => setOpen($toggle.getAttribute('aria-expanded') !== 'true');

  setOpen(open);
  $toggle.addEventListener('click', handleClick);

  return {
    destroy() {
      $toggle.removeEventListener('click', handleClick);
    }
  };
}
