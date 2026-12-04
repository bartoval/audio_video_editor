// @ts-check

import { effect } from '../../../../lib/signal';
import { LABEL, TRACK_ACTION } from '../../../../config/constants';
import { icon } from '../../../../ui';

/**
 * @typedef {Object} ClipToolbarViewOptions
 * @property {import('../../../../lib/signal').ReadonlySignal<string | null>} mode - the tool on
 * @property {(tool: string) => void} onToggle - a tool's button pressed
 */

/** Each tool's button: label, tooltip, icon, and what it does once on */
export const TOOLS = [
  {
    tool: TRACK_ACTION.CUT,
    label: LABEL.TOOL_CUT,
    tooltip: LABEL.TOOLBAR_CUT,
    hint: LABEL.TOOL_HINT_CUT,
    icon: 'scissors'
  },
  {
    tool: TRACK_ACTION.SPLIT,
    label: LABEL.TOOL_SPLIT,
    tooltip: LABEL.TOOLBAR_SPLIT,
    hint: LABEL.TOOL_HINT_SPLIT,
    icon: 'layout-split'
  },
  {
    tool: TRACK_ACTION.DUPLICATE,
    label: LABEL.TOOL_DUPLICATE,
    tooltip: LABEL.TOOLBAR_DUPLICATE,
    hint: LABEL.TOOL_HINT_DUPLICATE,
    icon: 'copy'
  },
  {
    tool: TRACK_ACTION.MUTE,
    label: LABEL.TOOL_MUTE,
    tooltip: LABEL.TOOLBAR_MUTE,
    hint: LABEL.TOOL_HINT_MUTE,
    icon: 'volume-mute-fill',
    size: /** @type {const} */ ('md')
  },
  {
    tool: TRACK_ACTION.DELETE,
    label: LABEL.TOOL_DELETE,
    tooltip: LABEL.TOOLBAR_DELETE,
    hint: LABEL.TOOL_HINT_DELETE,
    icon: 'trash'
  }
];

/**
 * The clip tools, one bar for the whole timeline, always there: a tool is picked first and acts
 * on each clip clicked afterwards; it stays on until its button is pressed again or Esc.
 * @param {HTMLElement} $parent - the bar goes first in it
 * @param {ClipToolbarViewOptions} options
 */
export function createClipToolbarView($parent, { mode, onToggle }) {
  const el = document.createElement('div');
  el.className = 'clip-toolbar';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', LABEL.CLIP_TOOLS);
  el.innerHTML = `
    <div class="toolbar-group toolbar-group--modes surface surface--well">
      ${TOOLS.map(
        tool => `
        <button type="button" data-tool="${tool.tool}" class="button button--ghost toolbar-btn" data-tooltip="${tool.tooltip}" aria-pressed="false">
          ${icon(tool.icon, tool.size ? { size: tool.size } : {})}<span class="toolbar-btn__label">${tool.label}</span>
        </button>`
      ).join('')}
    </div>
    <span class="clip-toolbar__hint" aria-live="polite"></span>
  `;
  $parent.prepend(el);

  const $hint = /** @type {HTMLElement} */ (el.querySelector('.clip-toolbar__hint'));

  el.addEventListener('click', event => {
    const tool = /** @type {HTMLElement} */ (event.target)
      .closest('[data-tool]')
      ?.getAttribute('data-tool');

    if (tool) onToggle(tool);
  });

  const dispose = effect(() => {
    const current = mode.get();

    el.querySelectorAll('[data-tool]').forEach($button => {
      const active = $button.getAttribute('data-tool') === current;
      $button.classList.toggle('active', active);
      $button.setAttribute('aria-pressed', String(active));
    });
    $hint.textContent = TOOLS.find(tool => tool.tool === current)?.hint ?? LABEL.TOOL_HINT_NONE;
  });

  return {
    destroy() {
      dispose();
      el.remove();
    }
  };
}
