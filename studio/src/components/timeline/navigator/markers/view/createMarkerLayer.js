import { createElement, applyTransform3d } from '../../../../../lib';
import { buttonClass, icon, startDrag } from '../../../../../ui';
import { LABEL } from '../../../../../config/constants';

/**
 * MarkerLayer view factory - renders marker pins on timeline
 */
export function createMarkerLayer($parent) {
  let handlers = {};

  const state = {
    markers: [],
    selectedId: null,
    translateX: 0
  };

  const $el = createElement('div', {
    className: 'markers',
    parent: $parent,
    attributes: { 'data-tooltip': LABEL.MARKERS_LANE }
  });

  // An empty lane says what it is for; it stays put while the timeline scrolls
  const $hint = createElement('div', {
    className: 'markers__hint',
    parent: $el,
    html: `${icon('marker', { size: 'sm' })}<span>${LABEL.MARKERS_HINT}</span>`
  });

  const $container = createElement('div', {
    className: 'marker-container',
    parent: $el
  });

  // Clears the lane; there while the lane has markers
  const $clear = createElement('button', {
    className: buttonClass({ variant: 'ghost', size: 'sm', className: 'markers__clear' }),
    parent: $el,
    attributes: { type: 'button', 'data-tooltip': LABEL.MARKERS_CLEAR_TITLE },
    html: `${icon('trash', { size: 'sm' })}<span>${LABEL.MARKERS_CLEAR}</span>`
  });
  $clear.hidden = true;

  const $ghost = createElement('div', {
    className: 'marker-ghost',
    parent: $container,
    html: icon('marker')
  });
  $ghost.style.display = 'none';

  const markerElements = new Map();
  const dragHandlers = new Map();

  let dragState = null;
  let clickTimeout = null;

  const timeToLabel = seconds => {
    const mins = Math.floor(seconds / 60);
    const secs = Math.floor(seconds % 60);

    return `${mins}:${secs.toString().padStart(2, '0')}`;
  };

  /** Pointer moves larger than this (px) make a press a drag instead of a click */
  const DRAG_THRESHOLD = 3;

  const createDragHandler = ($pin, markerId) => {
    let cancelDrag = null;
    let destroyed = false;

    const handlePointerDown = event => {
      if (event.button !== 0) {
        return;
      }

      event.preventDefault();

      const startX = event.clientX;
      const startY = event.clientY;
      const pinLeft = parseFloat($pin.style.left) || 0;
      let moved = false;

      dragState = { markerId, $pin, startPosX: pinLeft, currentPosX: pinLeft };
      $pin.classList.add('marker-dragging');

      cancelDrag = startDrag(event, {
        cursor: 'grabbing',
        onMove: moveEvent => {
          moved ||=
            Math.abs(moveEvent.clientX - startX) > DRAG_THRESHOLD ||
            Math.abs(moveEvent.clientY - startY) > DRAG_THRESHOLD;

          if (!dragState) {
            return;
          }

          const currentRect = $el.getBoundingClientRect();
          const posX = moveEvent.clientX - currentRect.left - state.translateX;

          dragState.currentPosX = Math.max(0, posX);
          dragState.$pin.style.left = `${dragState.currentPosX}px`;
        },
        onEnd: ({ cancelled }) => {
          cancelDrag = null;

          if (destroyed || !dragState) {
            return;
          }

          const { markerId: id, $pin: pin, currentPosX } = dragState;

          pin.classList.remove('marker-dragging');

          if (moved) {
            handlers.onMarkerDrag?.(id, currentPosX);
          } else if (!cancelled) {
            clickTimeout = setTimeout(() => {
              clickTimeout = null;
              handlers.onMarkerClick?.(id);
            }, 350);
          }

          dragState = null;
        }
      });
    };

    $pin.addEventListener('pointerdown', handlePointerDown);

    return {
      destroy() {
        destroyed = true;
        $pin.removeEventListener('pointerdown', handlePointerDown);
        cancelDrag?.();
      }
    };
  };

  const createMarkerPin = marker => {
    const label = marker.label || timeToLabel(marker.time);
    const $pin = createElement('button', {
      className: 'marker-pin',
      attributes: {
        'data-marker-id': marker.id,
        'data-tooltip': label,
        'aria-label': label,
        tabindex: '0'
      },
      html: icon('marker')
    });

    $pin.style.left = `${marker.posX}px`;

    const dragHandler = createDragHandler($pin, marker.id);
    dragHandlers.set(marker.id, dragHandler);

    $pin.addEventListener('dblclick', event => {
      event.preventDefault();
      event.stopPropagation();

      if (clickTimeout) {
        clearTimeout(clickTimeout);
        clickTimeout = null;
      }

      handlers.onMarkerRightClick?.(marker.id);
    });

    $pin.addEventListener('contextmenu', event => {
      event.preventDefault();
    });

    return $pin;
  };

  const render = () => {
    $hint.classList.toggle('is-hidden', state.markers.length > 0);
    $clear.hidden = state.markers.length === 0;
    const currentIds = new Set(state.markers.map(marker => marker.id));

    for (const [id, $pin] of markerElements) {
      if (!currentIds.has(id)) {
        const handler = dragHandlers.get(id);

        if (handler) {
          handler.destroy();
          dragHandlers.delete(id);
        }

        $pin.remove();
        markerElements.delete(id);
      }
    }

    for (const marker of state.markers) {
      let $pin = markerElements.get(marker.id);

      if (!$pin) {
        $pin = createMarkerPin(marker);
        markerElements.set(marker.id, $pin);
        $container.appendChild($pin);
      } else {
        const label = marker.label || timeToLabel(marker.time);
        $pin.style.left = `${marker.posX}px`;
        $pin.dataset.tooltip = label;
        $pin.setAttribute('aria-label', label);
      }

      $pin.classList.toggle('marker-active', marker.id === state.selectedId);
    }

    for (const marker of state.markers) {
      const $pin = markerElements.get(marker.id);
      if ($pin) {
        $container.appendChild($pin);
      }
    }
  };

  const updateTransform = () => {
    applyTransform3d($container, state.translateX, 0, 0);
  };

  const handleMouseMove = event => {
    // Over the Clear button a click clears: no marker preview there
    if (event.target.closest('.markers__clear')) {
      $ghost.style.display = 'none';

      return;
    }

    const rect = $el.getBoundingClientRect();
    const posX = event.clientX - rect.left - state.translateX;

    $ghost.style.display = 'block';
    $ghost.style.left = `${posX}px`;
  };

  const handleMouseLeave = () => {
    $ghost.style.display = 'none';
  };

  $el.addEventListener('mousedown', event => {
    if (event.button === 2) {
      return;
    }

    if (event.target.closest('.marker-pin, .markers__clear')) {
      return;
    }

    handlers.onLayerClick?.(event.clientX);
  });

  $el.addEventListener('contextmenu', event => {
    event.preventDefault();
  });

  $clear.addEventListener('click', () => handlers.onClearClick?.());
  $el.addEventListener('mousemove', handleMouseMove);
  $el.addEventListener('mouseleave', handleMouseLeave);

  return {
    el: $el,

    bind(newHandlers) {
      handlers = newHandlers;
    },

    setState(newState) {
      let needsRender = false;
      let needsTransform = false;

      if (newState.markers !== undefined) {
        state.markers = newState.markers;
        needsRender = true;
      }

      if (newState.selectedId !== undefined) {
        state.selectedId = newState.selectedId;
        needsRender = true;
      }

      if (newState.translateX !== undefined) {
        state.translateX = newState.translateX;
        needsTransform = true;
      }

      if (needsRender) {
        render();
      }

      if (needsTransform) {
        updateTransform();
      }
    },

    destroy() {
      if (clickTimeout) {
        clearTimeout(clickTimeout);
        clickTimeout = null;
      }

      for (const handler of dragHandlers.values()) {
        handler.destroy();
      }

      dragHandlers.clear();

      for (const $pin of markerElements.values()) {
        $pin.remove();
      }

      markerElements.clear();
      $el.removeEventListener('mousemove', handleMouseMove);
      $el.removeEventListener('mouseleave', handleMouseLeave);
      $el.remove();
    }
  };
}
