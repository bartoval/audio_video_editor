/** Resize handle factory - drag handle for video container resizing */
import { createElement } from '../../../../lib';
import { LABEL } from '../../../../config/constants';
import { RESIZE_BOUNDS, CSS_CLASS } from '../../../../config/ui';
import { icon, startDrag } from '../../../../ui';

/**
 * @param {HTMLElement} $parent
 * @param {() => DOMRect} getContainerRect
 * @param {(height: number) => void} onResize - the height the user dragged the video to, px
 */
export function createResizer($parent, getContainerRect, onResize) {
  let rafId = null;
  let initialOffset = 0;

  const $el = createElement('div', {
    className: CSS_CLASS.VIDEO_RESIZER,
    attributes: { 'data-tooltip': LABEL.RESIZE_VIDEO },
    html: icon('arrows-angle-expand'),
    parent: $parent
  });

  const handleMove = event => {
    if (rafId) {
      cancelAnimationFrame(rafId);
    }

    rafId = requestAnimationFrame(() => {
      const rect = getContainerRect();
      const newHeight = event.clientY - rect.top - initialOffset;
      const minHeight = window.innerHeight * RESIZE_BOUNDS.minHeightPercent;

      if (newHeight >= minHeight) {
        onResize(newHeight);
      }

      rafId = null;
    });
  };

  const handleEnd = () => {
    if (rafId) {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  $el.addEventListener('pointerdown', event => {
    event.preventDefault();
    initialOffset = event.clientY - getContainerRect().bottom;
    startDrag(event, { onMove: handleMove, onEnd: handleEnd, cursor: 'nwse-resize' });
  });

  return { el: $el };
}
