// @ts-check

/**
 * @typedef {Object} DragOptions
 * @property {(event: PointerEvent) => void} [onMove]
 * @property {(info: { event: PointerEvent | null, cancelled: boolean }) => void} [onEnd]
 *   cancelled: pointercancel, lost capture, window blur or the returned cancel()
 * @property {string} [cursor] - body cursor while dragging
 * @property {boolean | Element} [capture] - pointer capture target: the element the listener is on
 *   (true, default), a specific element, or none (false: keeps click targets for click handlers)
 */

/**
 * Follow a pointer from its pointerdown until it is released or the drag is interrupted.
 * Captures the pointer, so mouse, touch and pen behave the same and the drag keeps
 * working outside the element and the window. Text selection is off while dragging.
 * @param {PointerEvent} downEvent
 * @param {DragOptions} [options]
 * @returns {() => void} cancels the drag
 */
export function startDrag(downEvent, { onMove, onEnd, cursor = '', capture = true } = {}) {
  const target =
    capture instanceof Element
      ? capture
      : /** @type {Element} */ (downEvent.currentTarget || downEvent.target);
  const { pointerId } = downEvent;
  const { style } = document.body;
  const previous = { cursor: style.cursor, userSelect: style.userSelect };
  let active = true;

  try {
    if (capture) {
      target.setPointerCapture?.(pointerId);
    }
  } catch {
    // The pointer is already gone (or the event is synthetic): window listeners still work
  }

  style.userSelect = 'none';

  if (cursor) {
    style.cursor = cursor;
  }

  /** @param {Event} event */
  const isOurs = event => /** @type {PointerEvent} */ (event).pointerId === pointerId;

  /** @param {PointerEvent} event */
  const move = event => {
    if (isOurs(event)) {
      onMove?.(event);
    }
  };

  /**
   * @param {PointerEvent | null} event
   * @param {boolean} cancelled
   */
  const finish = (event, cancelled) => {
    if (!active) {
      return;
    }

    active = false;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', interrupt);
    window.removeEventListener('lostpointercapture', interrupt);
    window.removeEventListener('blur', blur);

    try {
      if (target.hasPointerCapture?.(pointerId)) {
        target.releasePointerCapture(pointerId);
      }
    } catch {
      // Nothing to release
    }

    style.cursor = previous.cursor;
    style.userSelect = previous.userSelect;
    onEnd?.({ event, cancelled });
  };

  /** @param {PointerEvent} event */
  const up = event => isOurs(event) && finish(event, false);
  /** @param {PointerEvent} event */
  const interrupt = event => isOurs(event) && finish(event, true);
  const blur = () => finish(null, true);

  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', interrupt);
  window.addEventListener('lostpointercapture', interrupt);
  window.addEventListener('blur', blur);

  return () => finish(null, true);
}
