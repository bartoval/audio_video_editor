// @ts-check
import { LABEL, TRACK_ACTION } from '../../../config/constants';
import * as ToolMode from '../../../services/ToolMode';
import { icon, iconCursor } from '../../../ui';

/** What the active tool does, shown next to the tools */
const HINTS = {
  [TRACK_ACTION.CUT]: LABEL.TOOL_HINT_CUT,
  [TRACK_ACTION.SPLIT]: LABEL.TOOL_HINT_SPLIT,
  [TRACK_ACTION.DUPLICATE]: LABEL.TOOL_HINT_DUPLICATE,
  [TRACK_ACTION.MUTE]: LABEL.TOOL_HINT_MUTE,
  [TRACK_ACTION.DELETE]: LABEL.TOOL_HINT_DELETE
};

/** Each tool's icon, also its pointer over the clips; Delete in the danger colour */
const CURSORS = {
  [TRACK_ACTION.CUT]: { icon: 'scissors', color: '--accent-default' },
  [TRACK_ACTION.SPLIT]: { icon: 'layout-split', color: '--accent-default' },
  [TRACK_ACTION.DUPLICATE]: { icon: 'copy', color: '--accent-default' },
  [TRACK_ACTION.MUTE]: { icon: 'volume-mute-fill', color: '--accent-default' },
  [TRACK_ACTION.DELETE]: { icon: 'trash', color: '--danger-default' }
};

/**
 * The pointer of a tool, set on the page as --tool-cursor (the clips use it)
 * @param {string | null} mode
 */
const setToolCursor = mode => {
  const style = document.documentElement.style;
  const cursor = mode && CURSORS[mode];

  if (!cursor) {
    style.removeProperty('--tool-cursor');

    return;
  }

  const color =
    getComputedStyle(document.documentElement).getPropertyValue(cursor.color).trim() || 'white';
  style.setProperty('--tool-cursor', iconCursor(cursor.icon, { color }));
};

/**
 * The clip tools, one bar for the whole timeline, always there. A tool is picked first and
 * acts on each clip clicked afterwards, any clip, no selection needed; it stays on until its
 * button is pressed again or Esc. One tool at a time (ToolMode).
 */
export function createClipToolbar() {
  const el = document.createElement('div');
  el.className = 'clip-toolbar';
  el.setAttribute('role', 'group');
  el.setAttribute('aria-label', 'Clip tools');
  el.innerHTML = `
    <div class="toolbar-group toolbar-group--modes">
      <button type="button" data-tool="${TRACK_ACTION.CUT}" class="button button--ghost toolbar-btn" data-tooltip="${LABEL.TOOLBAR_CUT}" aria-pressed="false">
        ${icon('scissors')}<span class="toolbar-btn__label">Cut</span>
      </button>
      <button type="button" data-tool="${TRACK_ACTION.SPLIT}" class="button button--ghost toolbar-btn" data-tooltip="${LABEL.TOOLBAR_SPLIT}" aria-pressed="false">
        ${icon('layout-split')}<span class="toolbar-btn__label">Split</span>
      </button>
      <button type="button" data-tool="${TRACK_ACTION.DUPLICATE}" class="button button--ghost toolbar-btn" data-tooltip="${LABEL.TOOLBAR_DUPLICATE}" aria-pressed="false">
        ${icon('copy')}<span class="toolbar-btn__label">Duplicate</span>
      </button>
      <button type="button" data-tool="${TRACK_ACTION.MUTE}" class="button button--ghost toolbar-btn" data-tooltip="${LABEL.TOOLBAR_MUTE}" aria-pressed="false">
        ${icon('volume-mute-fill', { size: 'md' })}<span class="toolbar-btn__label">Mute</span>
      </button>
      <button type="button" data-tool="${TRACK_ACTION.DELETE}" class="button button--ghost toolbar-btn" data-tooltip="${LABEL.TOOLBAR_DELETE}" aria-pressed="false">
        ${icon('trash')}<span class="toolbar-btn__label">Delete</span>
      </button>
    </div>
    <span class="clip-toolbar__hint" aria-live="polite"></span>
  `;

  const $hint = /** @type {HTMLElement} */ (el.querySelector('.clip-toolbar__hint'));

  /** @param {string | null} mode */
  const show = mode => {
    el.querySelectorAll('[data-tool]').forEach($button => {
      const active = $button.getAttribute('data-tool') === mode;
      $button.classList.toggle('active', active);
      $button.setAttribute('aria-pressed', String(active));
    });
    $hint.textContent = (mode && HINTS[mode]) || LABEL.TOOL_HINT_NONE;
    setToolCursor(mode);
  };

  el.addEventListener('click', event => {
    const tool = /** @type {HTMLElement} */ (event.target)
      .closest('[data-tool]')
      ?.getAttribute('data-tool');

    if (tool) {
      ToolMode.toggle(tool);
    }
  });

  const unsubscribe = ToolMode.onModeChange(show);
  show(ToolMode.getMode());

  return {
    el,

    destroy() {
      unsubscribe?.();
      setToolCursor(null);
      el.remove();
    }
  };
}
