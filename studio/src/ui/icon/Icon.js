// @ts-check

import { ICONS } from './icons';

/**
 * @typedef {'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl'} IconSize
 *   Token scale (--icon-size-*). Without a size the icon is 1em and follows the text.
 */

/**
 * @typedef {Object} IconOptions
 * @property {IconSize} [size]
 * @property {string} [className] - extra classes, e.g. 'spin'
 * @property {Record<string, string>} [attrs] - extra attributes, e.g. { 'data-tooltip': 'Drag' }
 */

/**
 * @param {string} name
 * @returns {string}
 */
const svg = name => {
  const paths = ICONS[name];

  if (!paths) {
    console.warn(`[Icon] Unknown icon "${name}"`);
  }

  return `<svg viewBox="0 0 16 16" fill="currentColor" focusable="false">${paths || ''}</svg>`;
};

/**
 * @param {string} name
 * @param {IconOptions} options
 */
const classesOf = (name, { size, className } = {}) =>
  ['icon', `icon-${name}`, size && `icon--${size}`, className].filter(Boolean).join(' ');

/** @param {string} value */
const escapeAttr = value =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

/**
 * Icon markup for templates: `<i class="icon icon-NAME">` with an inline SVG,
 * colored by `color` (currentColor).
 * @param {string} name - icon name, e.g. 'play-fill'
 * @param {IconOptions} [options]
 * @returns {string}
 */
export const icon = (name, options = {}) => {
  const attrs = options.attrs || {};
  const extra = Object.entries(attrs)
    .map(([key, value]) => ` ${key}="${escapeAttr(value)}"`)
    .join('');
  const hidden = 'aria-hidden' in attrs ? '' : ' aria-hidden="true"';

  return `<i class="${classesOf(name, options)}"${hidden}${extra}>${svg(name)}</i>`;
};

/**
 * Replace the icon shown by an existing icon element (e.g. play ↔ pause).
 * @param {Element | null | undefined} $icon
 * @param {string} name
 * @param {Omit<IconOptions, 'attrs'>} [options]
 */
export const setIcon = ($icon, name, options = {}) => {
  if (!$icon) {
    return;
  }

  $icon.className = classesOf(name, options);
  $icon.setAttribute('aria-hidden', 'true');
  $icon.innerHTML = svg(name);
};

/**
 * An icon as a mouse cursor, for a CSS `cursor` value. The image cannot read CSS
 * variables: the colour comes resolved (e.g. from getComputedStyle). A dark outline keeps
 * it visible on any background.
 * @param {string} name
 * @param {{ color: string, size?: number, fallback?: string }} options - size in px
 * @returns {string} e.g. `url("data:image/svg+xml,…") 11 11, pointer`
 */
export const iconCursor = (name, { color, size = 22, fallback = 'pointer' }) => {
  const image =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="-2 -2 20 20">` +
    `<g fill="${color}" stroke="black" stroke-width="1.2" stroke-linejoin="round" paint-order="stroke">` +
    `${ICONS[name] || ''}</g></svg>`;
  const hotspot = Math.round(size / 2);

  return `url("data:image/svg+xml,${encodeURIComponent(image)}") ${hotspot} ${hotspot}, ${fallback}`;
};
