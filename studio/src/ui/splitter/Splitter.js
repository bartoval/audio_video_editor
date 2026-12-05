// @ts-check

import { startDrag } from '../drag/startDrag';

/** Arrow keys move the boundary by this much, px */
const KEY_STEP = 16;

/**
 * @typedef {Object} SplitterOptions
 * @property {string} label - what it resizes, its accessible name
 * @property {number} value - the size of the panel before it, px
 * @property {number} min
 * @property {() => number} max - read when it moves: it may follow the window
 * @property {(value: number) => void} onChange - the panel's new size, px
 * @property {number} [reset] - the size a double click gives back; `value` when not given
 * @property {(value: number) => void} [onEnd] - a move is over (a drag let go, a key, a double
 *   click): the size it left, e.g. to keep it
 * @property {() => void} [onReset] - a double click gave back the `reset` size
 */

/**
 * The gap between two panels as a handle: dragged, or moved with the arrow keys (a separator),
 * it sizes the panel before it; the others take the rest. A double click gives back the size
 * it started with, or `reset`.
 * @param {SplitterOptions} options
 * @returns {{ el: HTMLElement, destroy: () => void }}
 */
export function createSplitter({
  label,
  value,
  min,
  max,
  onChange,
  reset = value,
  onEnd,
  onReset
}) {
  let current = value;

  const el = document.createElement('div');
  el.className = 'splitter grab';
  el.tabIndex = 0;
  el.setAttribute('role', 'separator');
  el.setAttribute('aria-orientation', 'vertical');
  el.setAttribute('aria-label', label);
  el.setAttribute('aria-valuemin', String(min));

  /** The largest size now (it may follow the window), told to assistive technology too */
  const upper = () => {
    const value = Math.round(Math.max(min, max()));
    el.setAttribute('aria-valuemax', String(value));
    return value;
  };
  const set = (/** @type {number} */ wanted) => {
    const next = Math.round(Math.min(Math.max(wanted, min), upper()));
    el.setAttribute('aria-valuenow', String(next));
    if (next === current) return;
    current = next;
    onChange(next);
  };
  upper();
  el.setAttribute('aria-valuenow', String(current));

  const handlePointerDown = (/** @type {PointerEvent} */ event) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const from = current;
    const startX = event.clientX;
    el.classList.add('is-dragging');
    startDrag(event, {
      cursor: 'col-resize',
      onMove: move => set(from + move.clientX - startX),
      onEnd: () => {
        el.classList.remove('is-dragging');
        onEnd?.(current);
      }
    });
  };

  const handleKeyDown = (/** @type {KeyboardEvent} */ event) => {
    const moves = {
      ArrowLeft: () => set(current - KEY_STEP),
      ArrowRight: () => set(current + KEY_STEP),
      Home: () => set(min),
      End: () => set(upper())
    };
    const move = moves[/** @type {keyof typeof moves} */ (event.key)];
    if (!move) return;
    event.preventDefault();
    move();
    onEnd?.(current);
  };

  const handleDoubleClick = () => {
    set(reset);
    onReset?.();
  };

  el.addEventListener('pointerdown', handlePointerDown);
  el.addEventListener('keydown', handleKeyDown);
  el.addEventListener('dblclick', handleDoubleClick);

  return {
    el,
    destroy() {
      el.removeEventListener('pointerdown', handlePointerDown);
      el.removeEventListener('keydown', handleKeyDown);
      el.removeEventListener('dblclick', handleDoubleClick);
      el.remove();
    }
  };
}
