import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import MinimapView from '../MinimapView';

describe('MinimapView', () => {
  let view;
  let callbacks;
  const $ = selector => document.querySelector(selector);
  const press = $target =>
    $target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, clientX: 0 }));

  beforeEach(() => {
    document.body.innerHTML = '';
    callbacks = { onResizeStart: vi.fn(), onViewportDragStart: vi.fn() };
    view = new MinimapView(document.body, callbacks);
  });

  afterEach(() => view.destroy());

  it('gives its edges a grab area wider than the thin grip they show', () => {
    expect($('.minimap-handle-left').classList.contains('grab')).toBe(true);
    expect($('.minimap-handle-right').classList.contains('grab')).toBe(true);
  });

  it('zooms from the edge pressed, its grab area included, and moves the view from elsewhere', () => {
    press($('.minimap-handle-left'));
    expect(callbacks.onResizeStart).toHaveBeenLastCalledWith(expect.any(PointerEvent), 'left');

    press($('.minimap-handle-right'));
    expect(callbacks.onResizeStart).toHaveBeenLastCalledWith(expect.any(PointerEvent), 'right');

    press($('.minimap-viewport'));
    expect(callbacks.onViewportDragStart).toHaveBeenCalledTimes(1);
    expect(callbacks.onResizeStart).toHaveBeenCalledTimes(2);
  });
});
