import { describe, it, expect, vi, afterEach } from 'vitest';
import { createSplitter } from '../Splitter';

describe('createSplitter', () => {
  let splitter;
  let onChange;

  const make = () => {
    onChange = vi.fn();
    splitter = createSplitter({ label: 'Resize', value: 400, min: 300, max: () => 600, onChange });
    document.body.append(splitter.el);
    return splitter.el;
  };
  const pointer = (type, target, clientX) =>
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, button: 0, clientX, bubbles: true, cancelable: true })
    );
  const key = (el, name) =>
    el.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true }));

  afterEach(() => {
    splitter?.destroy();
    document.body.innerHTML = '';
  });

  it('is a vertical separator with its name, size and limits', () => {
    const el = make();
    expect(el.getAttribute('role')).toBe('separator');
    expect(el.getAttribute('aria-orientation')).toBe('vertical');
    expect(el.getAttribute('aria-label')).toBe('Resize');
    expect(el.getAttribute('aria-valuenow')).toBe('400');
    expect(el.getAttribute('aria-valuemin')).toBe('300');
    expect(el.getAttribute('aria-valuemax')).toBe('600');
    expect(el.tabIndex).toBe(0);
  });

  it('sizes the panel by how far it is dragged, within its limits', () => {
    const el = make();
    pointer('pointerdown', el, 100);
    pointer('pointermove', window, 150);
    expect(onChange).toHaveBeenLastCalledWith(450);
    expect(el.classList.contains('is-dragging')).toBe(true);

    pointer('pointermove', window, 900);
    expect(onChange).toHaveBeenLastCalledWith(600);
    pointer('pointerup', window, 900);
    expect(el.classList.contains('is-dragging')).toBe(false);
  });

  it('moves with the arrow keys, Home and End', () => {
    const el = make();
    key(el, 'ArrowRight');
    expect(onChange).toHaveBeenLastCalledWith(416);
    key(el, 'Home');
    expect(onChange).toHaveBeenLastCalledWith(300);
    key(el, 'End');
    expect(onChange).toHaveBeenLastCalledWith(600);
    expect(el.getAttribute('aria-valuenow')).toBe('600');
  });

  it('gives back the size it started with on a double click', () => {
    const el = make();
    key(el, 'End');
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(onChange).toHaveBeenLastCalledWith(400);
  });

  it('says when a move is over, and gives back its reset size on a double click', () => {
    const onEnd = vi.fn();
    const onReset = vi.fn();
    splitter = createSplitter({
      label: 'Resize',
      value: 500,
      reset: 400,
      min: 300,
      max: () => 600,
      onChange: vi.fn(),
      onEnd,
      onReset
    });
    const el = splitter.el;
    document.body.append(el);

    pointer('pointerdown', el, 100);
    pointer('pointermove', window, 120);
    pointer('pointermove', window, 140);
    expect(onEnd).not.toHaveBeenCalled();
    pointer('pointerup', window, 140);
    expect(onEnd).toHaveBeenCalledOnce();
    expect(onEnd).toHaveBeenLastCalledWith(540);

    key(el, 'ArrowLeft');
    expect(onEnd).toHaveBeenLastCalledWith(524);

    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    expect(el.getAttribute('aria-valuenow')).toBe('400');
    expect(onReset).toHaveBeenCalledOnce();
  });

  it('stops answering once destroyed', () => {
    const el = make();
    splitter.destroy();
    key(el, 'ArrowRight');
    expect(onChange).not.toHaveBeenCalled();
  });
});
