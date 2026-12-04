// @ts-check

import { effect, fromStore } from '../../../../lib/signal';
import { TRACK_ACTION } from '../../../../config/constants';
import { uiStore } from '../../../../store';
import * as ToolMode from '../../../../services/ToolMode';
import { iconCursor } from '../../../../ui';
import { TOOLS, createClipToolbarView } from './createClipToolbarView';

/**
 * The pointer of a tool, set on the page as --tool-cursor (the clips use it): the tool's icon,
 * Delete in the danger colour
 * @param {string | null} mode
 */
const setToolCursor = mode => {
  const style = document.documentElement.style;
  const tool = TOOLS.find(item => item.tool === mode);

  if (!tool) {
    style.removeProperty('--tool-cursor');

    return;
  }

  const token = mode === TRACK_ACTION.DELETE ? '--danger-default' : '--accent-default';
  const color = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  style.setProperty('--tool-cursor', iconCursor(tool.icon, { color }));
};

/** The clip tools: one at a time, the session's tool in uiStore (ToolMode). */
export default class ClipToolbarPresenter {
  #view;
  #disposeCursor;

  /** @param {HTMLElement} $parent */
  constructor($parent) {
    const mode = fromStore(uiStore, () => uiStore.getState().toolMode);

    this.#view = createClipToolbarView($parent, { mode, onToggle: ToolMode.toggle });
    this.#disposeCursor = effect(() => setToolCursor(mode.get()));
  }

  destroy() {
    this.#disposeCursor();
    setToolCursor(null);
    this.#view.destroy();
  }
}
