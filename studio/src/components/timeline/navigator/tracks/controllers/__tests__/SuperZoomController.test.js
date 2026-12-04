import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const popup = { mount: vi.fn(), show: vi.fn(), hide: vi.fn(), destroy: vi.fn() };
vi.mock('../../views/SuperZoomPopup', () => ({
  default: class {
    constructor() {
      return popup;
    }
  }
}));

import SuperZoomController from '../SuperZoomController';
import * as SuperZoomService from '../../../../../../services/SuperZoomService';

describe('SuperZoomController', () => {
  let $content;
  let controller;

  const hover = () => {
    $content.dispatchEvent(new MouseEvent('mouseenter', { clientX: 50, clientY: 10 }));
    $content.dispatchEvent(new MouseEvent('mousemove', { clientX: 60, clientY: 10 }));
    vi.advanceTimersByTime(20);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    $content = document.createElement('div');
    document.body.appendChild($content);
    controller = new SuperZoomController(
      $content,
      { duration: 0, read: async () => new Float32Array(2) },
      () => ({
        startTime: 0,
        duration: 10
      })
    );
    controller.setTimeCalculator(clientX => clientX / 10);
    SuperZoomService.enable();
  });

  afterEach(() => {
    controller.destroy();
    SuperZoomService.disable();
    SuperZoomService.destroyPopup();
    $content.remove();
    vi.useRealTimers();
  });

  it('magnifies any hovered track, selected or not', () => {
    hover();

    // The clip's edges go along, so the popup can sit above the clip
    expect(popup.show).toHaveBeenCalledWith(60, 10, 6, expect.anything(), 10, 0, {
      top: expect.any(Number),
      bottom: expect.any(Number)
    });
  });

  it('shows nothing when SuperZoom is turned off before the frame', () => {
    $content.dispatchEvent(new MouseEvent('mouseenter', { clientX: 50, clientY: 10 }));
    SuperZoomService.disable();
    vi.advanceTimersByTime(20);

    expect(popup.show).not.toHaveBeenCalled();
  });

  it('hides the popup when the pointer leaves the track', () => {
    hover();
    $content.dispatchEvent(new MouseEvent('mouseleave'));

    expect(popup.hide).toHaveBeenCalled();
  });

  it('shows nothing while SuperZoom is off', () => {
    SuperZoomService.disable();
    hover();

    expect(popup.show).not.toHaveBeenCalled();
  });
});
