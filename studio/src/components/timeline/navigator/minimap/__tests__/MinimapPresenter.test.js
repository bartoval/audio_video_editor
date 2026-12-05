import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import MinimapPresenter from '../MinimapPresenter';
import MinimapView from '../MinimapView';
import { LABEL } from '../../../../../config/constants';
import { formatTime } from '../../../../../lib';
import * as ShortcutService from '../../../../../services/ShortcutService';
import { registerNavigatorShortcuts } from '../../registerNavigatorShortcuts';

describe('MinimapPresenter, from the keyboard', () => {
  let minimap;
  let onScroll;
  let onZoom;
  const $viewport = () => document.querySelector('.minimap-viewport');
  const key = (name, init = {}) => {
    const event = new KeyboardEvent('keydown', {
      key: name,
      cancelable: true,
      bubbles: true,
      ...init
    });
    $viewport().dispatchEvent(event);
    return event;
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    // 1000 px for 100 s: 10 px a second
    vi.spyOn(MinimapView.prototype, 'getTrackWidth').mockReturnValue(1000);
    onScroll = vi.fn();
    onZoom = vi.fn();
    minimap = new MinimapPresenter(document.body, { onScroll, onZoom });
    minimap.init(100);
    minimap.updateViewport(20, 30);
  });

  afterEach(() => {
    minimap.destroy();
    vi.restoreAllMocks();
  });

  it('tells what is in view, as a slider does', () => {
    expect($viewport().getAttribute('aria-valuenow')).toBe('20');
    expect($viewport().getAttribute('aria-valuemax')).toBe('100');
    expect($viewport().getAttribute('aria-valuetext')).toBe(
      LABEL.TIMELINE_VIEWPORT_RANGE(formatTime(20), formatTime(30), formatTime(100))
    );
  });

  it('scrolls a tenth of the view with the arrows, a whole view with Shift, to the ends with Home and End', () => {
    expect(key('ArrowRight').defaultPrevented).toBe(true);
    expect(onScroll).toHaveBeenLastCalledWith(21);

    key('ArrowLeft', { shiftKey: true });
    expect(onScroll).toHaveBeenLastCalledWith(11);

    key('End');
    expect(onScroll).toHaveBeenLastCalledWith(90);
    key('ArrowRight');
    expect(onScroll).toHaveBeenLastCalledWith(90);

    key('Home');
    expect(onScroll).toHaveBeenLastCalledWith(0);
  });

  it('zooms with + and -, as the wheel does, and leaves other keys to the page', () => {
    key('+');
    expect(onZoom).toHaveBeenLastCalledWith(expect.objectContaining({ visibleDuration: 9 }));
    key('-');
    expect(onZoom.mock.lastCall[0].visibleDuration).toBeCloseTo(9.9);

    expect(key('a').defaultPrevented).toBe(false);
  });

  it('scrolls from a focused fader and leaves word selection to a text field', () => {
    ShortcutService.init();
    const cleanup = registerNavigatorShortcuts({
      scrollBy: fraction => minimap.scrollBy(fraction)
    });
    const input = document.createElement('input');
    input.type = 'range';
    document.body.append(input);
    input.focus();
    const localArrow = vi.fn();
    input.addEventListener('keydown', localArrow);
    const press = (key, repeat = false) =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', {
          key,
          ctrlKey: true,
          shiftKey: true,
          repeat,
          bubbles: true,
          cancelable: true
        })
      );

    try {
      press('ArrowRight');
      press('ArrowRight', true);
      press('ArrowLeft');
      expect(onScroll.mock.calls).toEqual([[21], [22], [21]]);
      expect(localArrow).not.toHaveBeenCalled();
      expect(document.activeElement).toBe(input);

      input.type = 'text';
      expect(press('ArrowLeft')).toBe(true);
      expect(localArrow).toHaveBeenCalledOnce();
      expect(onScroll).toHaveBeenCalledTimes(3);
    } finally {
      cleanup();
      ShortcutService.destroy();
      input.remove();
    }
  });
});
