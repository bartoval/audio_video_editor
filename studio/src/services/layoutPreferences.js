// @ts-check
/**
 * How this person arranged the screen on this device, kept across reloads: a convenience, not
 * the project's (which lives in IndexedDB). Storage may be blocked (a private window, cleared or
 * blocked site data): then nothing is kept and the layout's own sizes apply.
 */

const SIDE_COLUMN_KEY = 'studio.sideColumnWidth';

/** The side column's width as last dragged, px, or null when none is kept */
export function readSideColumnWidth() {
  try {
    const width = Number(localStorage.getItem(SIDE_COLUMN_KEY));
    return Number.isFinite(width) && width > 0 ? width : null;
  } catch {
    return null;
  }
}

/** @param {number} width - px */
export function saveSideColumnWidth(width) {
  try {
    localStorage.setItem(SIDE_COLUMN_KEY, String(Math.round(width)));
  } catch {
    // not kept: the next visit starts from the layout's width
  }
}

/** Back to the layout's own width next time */
export function clearSideColumnWidth() {
  try {
    localStorage.removeItem(SIDE_COLUMN_KEY);
  } catch {
    // nothing kept to clear
  }
}
