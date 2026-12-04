import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { signal } from '../../../lib/signal';
import { TRACKS } from '../../../config/constants';
import { createNavigatorView } from '../view/createNavigatorView';

describe('createNavigatorView', () => {
  let view;
  let options;

  beforeEach(() => {
    vi.useFakeTimers();
    options = {
      snap: signal(true),
      superZoom: signal(false),
      onSnapToggle: vi.fn(),
      onSuperZoomToggle: vi.fn(),
      onZoom: vi.fn(),
      onWheelZoom: vi.fn(),
      onHover: vi.fn(),
      fillLanes: vi.fn(({ nav }) => {
        const $lane = document.createElement('div');
        $lane.className = 'lane';
        $lane.innerHTML = '<div class="track-content" data-zone-id="c1"></div>';
        nav.append($lane);
      })
    };
    view = createNavigatorView(document.body, options);
  });

  afterEach(() => {
    view.destroy();
    vi.useRealTimers();
  });

  const $nav = () => document.querySelector('.navigator');

  it('puts the lanes first and the minimap at their foot', () => {
    expect(options.fillLanes).toHaveBeenCalledOnce();
    expect([...$nav().children].map($child => $child.className)).toEqual([
      'lane',
      'minimap-container'
    ]);
    expect(view.minimap).toBe($nav().lastElementChild);
  });

  it('shows Snap and SuperZoom as they are, and reports their buttons', () => {
    const $snap = document.querySelector('[data-option="snap"]');
    const $superZoom = document.querySelector('[data-option="superzoom"]');

    expect($snap.getAttribute('aria-pressed')).toBe('true');
    expect($superZoom.getAttribute('aria-pressed')).toBe('false');

    options.superZoom.set(true);
    expect($superZoom.classList.contains('active')).toBe(true);

    $snap.click();
    $superZoom.click();
    expect(options.onSnapToggle).toHaveBeenCalledOnce();
    expect(options.onSuperZoomToggle).toHaveBeenCalledOnce();
  });

  it('reports the zoom buttons', () => {
    for (const action of ['out', 'fit', 'in']) {
      document.querySelector(`[data-zoom="${action}"]`).click();
    }

    expect(options.onZoom.mock.calls.map(([action]) => action)).toEqual(['out', 'fit', 'in']);
  });

  it('zooms with Ctrl + wheel, once a frame, and leaves a plain wheel alone', () => {
    const wheel = ctrlKey => {
      const event = new WheelEvent('wheel', { deltaY: 50, cancelable: true });
      // happy-dom leaves the modifier keys out of WheelEvent's options
      Object.defineProperty(event, 'ctrlKey', { value: ctrlKey });
      $nav().dispatchEvent(event);
      return event;
    };

    expect(wheel(false).defaultPrevented).toBe(false);
    expect(wheel(true).defaultPrevented).toBe(true);
    wheel(true);
    vi.advanceTimersByTime(20);

    expect(options.onWheelZoom).toHaveBeenCalledOnce();
    expect(options.onWheelZoom).toHaveBeenCalledWith(100);
  });

  it('reports the clip under the pointer, and nothing over the minimap', () => {
    const $clip = document.querySelector('[data-zone-id="c1"]');
    $clip.dispatchEvent(new MouseEvent('mousemove', { bubbles: true, clientX: 40, clientY: 5 }));

    expect(options.onHover).toHaveBeenLastCalledWith(
      expect.objectContaining({ zoneId: 'c1', clientX: 40, clientY: 5 })
    );

    vi.advanceTimersByTime(TRACKS.TOOLTIP_THROTTLE_MS + 1);
    view.minimap.dispatchEvent(new MouseEvent('mousemove', { bubbles: true }));

    expect(options.onHover).toHaveBeenLastCalledWith(null);
  });
});
