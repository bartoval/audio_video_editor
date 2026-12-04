// @ts-check

/** How many hues the rows take in turn (--track-hue-1 to -6 in tokens.css) */
export const TRACK_HUE_COUNT = 6;

/**
 * The hue of a timeline row's clips, as a CSS value for --clip-hue.
 * @param {number} rowIndex - the row's place in the project, from 0
 * @returns {string}
 */
export const clipHue = rowIndex =>
  `var(--track-hue-${(Math.max(0, rowIndex) % TRACK_HUE_COUNT) + 1})`;
