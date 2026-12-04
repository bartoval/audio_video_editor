import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as ToolMode from '../../../../../services/ToolMode';
import { signal } from '../../../../../lib/signal';
import { LABEL, TRACK_ACTION } from '../../../../../config/constants';
import { createClipToolbarView } from '../createClipToolbarView';
import ClipToolbarPresenter from '../ClipToolbarPresenter';

const $tool = tool => document.querySelector(`.clip-toolbar [data-tool="${tool}"]`);
const $hint = () => document.querySelector('.clip-toolbar__hint');

describe('createClipToolbarView', () => {
  let mode;
  let onToggle;
  let view;

  beforeEach(() => {
    mode = signal(null);
    onToggle = vi.fn();
    view = createClipToolbarView(document.body, { mode, onToggle });
  });

  afterEach(() => view.destroy());

  it('offers every tool, with none on at first', () => {
    const tools = [...document.querySelectorAll('[data-tool]')].map($b => $b.dataset.tool);

    expect(tools).toEqual(['cut', 'split', 'duplicate', 'mute', 'delete']);
    expect(document.querySelector('.clip-toolbar .active')).toBeNull();
    expect($hint().textContent).toBe(LABEL.TOOL_HINT_NONE);
  });

  it('reports the tool pressed and shows the one on', () => {
    $tool('mute').click();
    expect(onToggle).toHaveBeenCalledWith(TRACK_ACTION.MUTE);

    mode.set(TRACK_ACTION.MUTE);

    expect($tool('mute').getAttribute('aria-pressed')).toBe('true');
    expect($hint().textContent).toBe(LABEL.TOOL_HINT_MUTE);
  });
});

describe('ClipToolbarPresenter', () => {
  let presenter;

  beforeEach(() => {
    ToolMode.deactivate();
    presenter = new ClipToolbarPresenter(document.body);
  });

  afterEach(() => {
    presenter.destroy();
    ToolMode.deactivate();
  });

  it('turns a tool on until its button is pressed again', () => {
    $tool('mute').click();

    expect(ToolMode.getMode()).toBe(TRACK_ACTION.MUTE);
    expect($tool('mute').classList.contains('active')).toBe(true);
    expect(document.documentElement.style.getPropertyValue('--tool-cursor')).not.toBe('');

    $tool('mute').click();

    expect(ToolMode.getMode()).toBeNull();
    expect($tool('mute').classList.contains('active')).toBe(false);
    expect(document.documentElement.style.getPropertyValue('--tool-cursor')).toBe('');
  });

  it('keeps one tool at a time, also when a shortcut picks it', () => {
    $tool('delete').click();
    ToolMode.toggle(TRACK_ACTION.CUT);

    expect($tool('cut').classList.contains('active')).toBe(true);
    expect($tool('delete').classList.contains('active')).toBe(false);
    expect($hint().textContent).toBe(LABEL.TOOL_HINT_CUT);
  });
});
