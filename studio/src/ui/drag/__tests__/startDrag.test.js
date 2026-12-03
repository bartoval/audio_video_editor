import { describe, it, expect, vi, beforeEach } from 'vitest';
import { startDrag } from '../startDrag';

const pointer = (type, init = {}) =>
  new PointerEvent(type, { bubbles: true, pointerId: 1, clientX: 0, clientY: 0, ...init });

describe('startDrag', () => {
  let element;

  beforeEach(() => {
    document.body.innerHTML = '';
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    element = document.createElement('div');
    document.body.appendChild(element);
  });

  const begin = options => {
    const down = pointer('pointerdown');
    Object.defineProperty(down, 'currentTarget', { value: element });
    return startDrag(down, options);
  };

  it('reports moves of the same pointer until it is released', () => {
    const onMove = vi.fn();
    const onEnd = vi.fn();
    begin({ onMove, onEnd });

    element.dispatchEvent(pointer('pointermove', { clientX: 10 }));
    element.dispatchEvent(pointer('pointermove', { pointerId: 2, clientX: 99 }));
    element.dispatchEvent(pointer('pointerup', { clientX: 12 }));
    element.dispatchEvent(pointer('pointermove', { clientX: 20 }));

    expect(onMove).toHaveBeenCalledTimes(1);
    expect(onMove.mock.calls[0][0].clientX).toBe(10);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd.mock.calls[0][0].cancelled).toBe(false);
  });

  it('ends as cancelled on pointercancel', () => {
    const onEnd = vi.fn();
    begin({ onEnd });

    element.dispatchEvent(pointer('pointercancel'));

    expect(onEnd).toHaveBeenCalledWith(expect.objectContaining({ cancelled: true }));
  });

  it('ends as cancelled when the window loses focus', () => {
    const onEnd = vi.fn();
    begin({ onEnd });

    window.dispatchEvent(new Event('blur'));

    expect(onEnd).toHaveBeenCalledWith({ event: null, cancelled: true });
  });

  it('can be cancelled by the caller, only once', () => {
    const onEnd = vi.fn();
    const cancel = begin({ onEnd });

    cancel();
    cancel();
    element.dispatchEvent(pointer('pointerup'));

    expect(onEnd).toHaveBeenCalledTimes(1);
  });

  it('sets the cursor and blocks text selection while dragging, then restores them', () => {
    document.body.style.cursor = 'auto';
    begin({ cursor: 'grabbing' });

    expect(document.body.style.cursor).toBe('grabbing');
    expect(document.body.style.userSelect).toBe('none');

    element.dispatchEvent(pointer('pointerup'));

    expect(document.body.style.cursor).toBe('auto');
    expect(document.body.style.userSelect).toBe('');
  });

  it('captures the pointer on the given element, or not at all', () => {
    const point = document.createElement('span');
    element.appendChild(point);
    point.setPointerCapture = vi.fn();
    element.setPointerCapture = vi.fn();

    begin({ capture: point });
    expect(point.setPointerCapture).toHaveBeenCalledWith(1);

    begin({ capture: false });
    expect(element.setPointerCapture).not.toHaveBeenCalled();
  });
});
