// @ts-check
import { LABEL } from '../../../config/constants';
import { escapeHtml, toMegabytes } from '../../../lib';
import { icon } from '../../../ui';

/**
 * @typedef {Object} StemsDialogFacts
 * @property {string} name - the song
 * @property {number} clipCount - its clips on the timeline, which the stems will replace
 * @property {import('@types').StemsEngine} engine - where it runs: the GPU with WebGPU, else the CPU
 * @property {number} [download] - the bytes of the model it downloads first, 0 when this device
 *   has it
 */

/**
 * What separating a song will do: the stems replace its clips on the timeline (or go on rows of
 * their own). On the CPU, a warning that it is slower; the model to download first, if any.
 * @param {StemsDialogFacts} facts
 * @returns {HTMLElement}
 */
export function createStemsDialogView({ name, clipCount, engine, download = 0 }) {
  const megabytes = toMegabytes(download);
  /** @param {string} iconName @param {string} text @param {string} [modifier] */
  const note = (iconName, text, modifier = '') => `
    <p class="stems-dialog__note${modifier}">
      ${icon(iconName, { size: 'sm', className: 'stems-dialog__note-icon' })}
      <span>${text}</span>
    </p>`;

  const el = document.createElement('div');
  el.className = 'stems-dialog stack';
  el.innerHTML = `
    <p class="stems-dialog__what">${LABEL.STEMS_WHAT(escapeHtml(name))}</p>
    <p class="stems-dialog__timeline">${clipCount > 0 ? LABEL.STEMS_REPLACE(clipCount) : LABEL.STEMS_NOT_ON_TIMELINE}</p>
    ${engine === 'cpu' ? note('exclamation-triangle', LABEL.STEMS_ON_CPU, ' stems-dialog__note--warning') : ''}
    ${megabytes ? note('download', LABEL.STEMS_DOWNLOAD_FIRST(megabytes)) : ''}
  `;
  return el;
}
