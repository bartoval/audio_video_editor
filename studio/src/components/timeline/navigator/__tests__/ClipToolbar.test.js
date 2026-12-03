import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as ToolMode from '../../../../services/ToolMode';
import { LABEL, TRACK_ACTION } from '../../../../config/constants';
import { createClipToolbar } from '../ClipToolbar';

describe('ClipToolbar', () => {
  let toolbar;
  const $tool = tool => toolbar.el.querySelector(`[data-tool="${tool}"]`);
  const $hint = () => toolbar.el.querySelector('.clip-toolbar__hint');

  beforeEach(() => {
    ToolMode.deactivate();
    toolbar = createClipToolbar();
    document.body.append(toolbar.el);
  });

  afterEach(() => {
    toolbar.destroy();
    ToolMode.deactivate();
  });

  it('offers every tool, with none on at first', () => {
    const tools = [...toolbar.el.querySelectorAll('[data-tool]')].map($b => $b.dataset.tool);

    expect(tools).toEqual(['cut', 'split', 'duplicate', 'mute', 'delete']);
    expect(toolbar.el.querySelector('.active')).toBeNull();
    expect($hint().textContent).toBe(LABEL.TOOL_HINT_NONE);
  });

  it('turns a tool on until its button is pressed again', () => {
    $tool('mute').click();

    expect(ToolMode.getMode()).toBe(TRACK_ACTION.MUTE);
    expect($tool('mute').getAttribute('aria-pressed')).toBe('true');
    expect($hint().textContent).toBe(LABEL.TOOL_HINT_MUTE);

    $tool('mute').click();

    expect(ToolMode.getMode()).toBeNull();
    expect($tool('mute').classList.contains('active')).toBe(false);
  });

  it('keeps one tool at a time, also when a shortcut picks it', () => {
    $tool('delete').click();
    ToolMode.toggle(TRACK_ACTION.CUT);

    expect($tool('cut').classList.contains('active')).toBe(true);
    expect($tool('delete').classList.contains('active')).toBe(false);
    expect($hint().textContent).toBe(LABEL.TOOL_HINT_CUT);
  });
});
