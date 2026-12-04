import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import ScrubberView from '../ScrubberView';
import { MARGIN } from '../../../../../config/ui';

const rulerView = {
  getRange: () => ({ left: 0, right: 1000 }),
  getMaxWidth: () => 1000,
  getWidth: () => 1000,
  getPosX: () => 0,
  moveTo: vi.fn(),
  updateFrame: vi.fn()
};

const pointer = (type, target, clientX) =>
  target.dispatchEvent(
    new PointerEvent(type, { pointerId: 1, button: 0, clientX, clientY: 5, bubbles: true })
  );

describe('ScrubberView drag', () => {
  let $timeline;
  let scrubber;
  let callbacks;

  beforeEach(() => {
    $timeline = document.createElement('div');
    $timeline.className = 'timeline';
    const $navigator = document.createElement('div');
    $navigator.className = 'navigator';
    $timeline.appendChild($navigator);
    document.body.appendChild($timeline);
    callbacks = {
      lineArea: $timeline,
      onMove: vi.fn(),
      onDragStart: vi.fn(),
      onDragEnd: vi.fn(),
      // Snaps to the nearest 100 px
      snap: vi.fn(posX => Math.round(posX / 100) * 100)
    };
    scrubber = new ScrubberView($navigator, rulerView, callbacks);
    scrubber.init();
  });

  afterEach(() => {
    scrubber.destroy();
    $timeline.remove();
  });

  it('reports the start and the end of a drag, and lands on the snapped position', () => {
    const $handle = $timeline.querySelector('[data-testid="scrubber-handle"]');
    pointer('pointerdown', $handle, 10);
    expect(callbacks.onDragStart).toHaveBeenCalledOnce();

    pointer('pointermove', window, 180);
    // 180 px from the navigator's edge, where time 0 is MARGIN in: it lands on 200
    expect(callbacks.snap).toHaveBeenCalledOnce();
    expect(callbacks.snap.mock.calls[0][0]).toBe(180 - MARGIN);
    expect(scrubber.getPosX()).toBe(200);

    pointer('pointerup', window, 180);
    expect(callbacks.onDragEnd).toHaveBeenCalledOnce();
    expect(callbacks.onDragStart).toHaveBeenCalledOnce();
  });
});
