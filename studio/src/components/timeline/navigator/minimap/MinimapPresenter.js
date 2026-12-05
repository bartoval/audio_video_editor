import RulerView from '../ruler/RulerView';
import MinimapView from './MinimapView';
import { startDrag } from '../../../../ui';

/**
 * Minimap Presenter - Orchestrates state, drag/resize logic, and RulerView
 *
 * Features:
 * - RulerView as background showing full timeline
 * - Viewport rectangle shows current visible area
 * - Click to navigate, drag viewport to pan
 * - Resize handles to zoom via viewport width
 */
export default class MinimapPresenter {
  #view = null;
  #ruler = null;
  #duration = 0;
  #barWidth = 0;
  #scaleFactorX = 1;
  #viewportWidth = 0;
  #viewportPosX = 0;
  #minViewportWidth = 20;
  #maxViewportWidth = 0;
  #isDragging = false;
  /** The project's markers, drawn again whenever the scale changes */
  #markers = [];
  /** @type {(() => void) | null} */
  #cancelDrag = null;
  #wasDragging = false;
  #dragStartX = 0;
  #dragStartViewportX = 0;
  #isResizing = false;
  #resizeEdge = null;
  #resizeStartX = 0;
  #resizeStartWidth = 0;
  #resizeStartPosX = 0;
  #isUserResizing = false;
  /** What the timeline showed while a handle was held: applied on release */
  #pendingViewport = null;
  #onNavigate = null;
  #onScroll = null;
  #onZoom = null;

  constructor($parent, callbacks = {}) {
    this.#onNavigate = callbacks.onNavigate || (() => {});
    // Dragging the viewport scrolls the view; a click moves the playhead
    this.#onScroll = callbacks.onScroll || this.#onNavigate;
    this.#onZoom = callbacks.onZoom || null;

    this.#view = new MinimapView($parent, {
      onTrackClick: event => this.#handleClick(event),
      onViewportDragStart: (event, clickX) => this.#handleViewportDragStart(event, clickX),
      onResizeStart: (event, edge) => this.#startResize(event, edge),
      onWheel: event => this.#handleWheel(event)
    });

    this.#ruler = new RulerView(this.#view.getRulerContainer());
  }

  init(duration) {
    this.#duration = duration;
    this.#barWidth = this.#view.getTrackWidth();
    this.#scaleFactorX = this.#barWidth / duration;
    this.#maxViewportWidth = this.#barWidth;

    this.#ruler.initMinimap(duration);
    this.#drawMarkers();

    return true;
  }

  updateViewport(viewportStartTime, viewportEndTime) {
    // The handle stays under the pointer while held; the timeline may stop at a zoom limit
    // or at 0, so the minimap catches up on release
    if (this.#isUserResizing) {
      this.#pendingViewport = [viewportStartTime, viewportEndTime];

      return;
    }

    const startX = viewportStartTime * this.#scaleFactorX;
    const endX = viewportEndTime * this.#scaleFactorX;
    const width = Math.max(this.#minViewportWidth, endX - startX);

    this.#viewportPosX = startX;
    this.#viewportWidth = width;

    this.#view.setViewport(startX, width);
  }

  updatePlayhead(time) {
    const posX = time * this.#scaleFactorX;
    this.#view.setPlayhead(posX);
  }

  /** The project's markers changed: a tick for each, at its time */
  renderMarkers(markers) {
    this.#markers = markers;
    this.#drawMarkers();
  }

  #drawMarkers() {
    this.#view.renderMarkers(this.#markers, this.#scaleFactorX);
  }

  zoom() {
    this.#barWidth = this.#view.getTrackWidth();
    this.#scaleFactorX = this.#barWidth / this.#duration;
    this.#maxViewportWidth = this.#barWidth;
    this.#drawMarkers();
  }

  setDuration(duration) {
    this.#duration = duration;
    this.#scaleFactorX = this.#barWidth / duration;
    this.#ruler.initMinimap(duration);
    this.#drawMarkers();
  }

  destroy() {
    this.#cancelDrag?.();

    this.#ruler?.destroy();
    this.#view?.destroy();

    this.#ruler = null;
    this.#view = null;
    this.#onNavigate = null;
    this.#onScroll = null;
    this.#onZoom = null;
  }

  #handleClick = event => {
    if (this.#wasDragging) {
      this.#wasDragging = false;

      return;
    }

    const clickX = this.#view.getClickPosition(event.clientX);
    const time = Math.max(0, Math.min(clickX / this.#scaleFactorX, this.#duration));

    this.#onNavigate(time);
  };

  #handleViewportDragStart = (event, clickX) => {
    if (clickX < this.#viewportPosX || clickX > this.#viewportPosX + this.#viewportWidth) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    this.#isDragging = true;
    this.#dragStartX = event.clientX;
    this.#dragStartViewportX = this.#viewportPosX;

    this.#cancelDrag = startDrag(event, {
      onMove: this.#handleMouseMove,
      onEnd: this.#handleMouseUp,
      cursor: 'grabbing'
    });
  };

  #handleMouseMove = event => {
    if (!this.#isDragging) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    const deltaX = event.clientX - this.#dragStartX;
    let newPosX = this.#dragStartViewportX + deltaX;

    const maxPosX = this.#barWidth - this.#viewportWidth;
    newPosX = Math.max(0, Math.min(newPosX, maxPosX));

    this.#viewportPosX = newPosX;
    this.#view.setViewport(newPosX, this.#viewportWidth);

    const time = newPosX / this.#scaleFactorX;
    this.#onScroll(time);
  };

  #handleMouseUp = () => {
    if (this.#isDragging) {
      this.#swallowNextClick();
    }

    this.#isDragging = false;
    this.#cancelDrag = null;
  };

  /**
   * The click that ends a drag is not a navigation. Only that one: a drag released outside
   * the minimap fires no click, and the flag must not eat the next real one.
   */
  #swallowNextClick() {
    this.#wasDragging = true;
    setTimeout(() => {
      this.#wasDragging = false;
    }, 0);
  }

  #endUserResize() {
    this.#isUserResizing = false;

    if (this.#pendingViewport) {
      const [start, end] = this.#pendingViewport;
      this.#pendingViewport = null;
      this.updateViewport(start, end);
    }
  }

  #startResize(event, edge) {
    event.preventDefault();
    event.stopPropagation();

    this.#isResizing = true;
    this.#isUserResizing = true;
    this.#resizeEdge = edge;
    this.#resizeStartX = event.clientX;
    this.#resizeStartWidth = this.#viewportWidth;
    this.#resizeStartPosX = this.#viewportPosX;

    this.#cancelDrag = startDrag(event, {
      onMove: this.#handleResizeMove,
      onEnd: this.#handleResizeUp,
      cursor: 'ew-resize'
    });
  }

  #handleResizeMove = event => {
    if (!this.#isResizing) {
      return;
    }

    event.preventDefault();

    const deltaX = event.clientX - this.#resizeStartX;
    let newWidth, newPosX;

    if (this.#resizeEdge === 'left') {
      newWidth = this.#resizeStartWidth - deltaX;
      newPosX = this.#resizeStartPosX + deltaX;

      if (newWidth < this.#minViewportWidth) {
        newWidth = this.#minViewportWidth;
        newPosX = this.#resizeStartPosX + this.#resizeStartWidth - this.#minViewportWidth;
      }

      if (newWidth > this.#maxViewportWidth) {
        newWidth = this.#maxViewportWidth;
        newPosX = 0;
      }

      if (newPosX < 0) {
        newPosX = 0;
        newWidth = this.#resizeStartPosX + this.#resizeStartWidth;
      }
    } else {
      newWidth = this.#resizeStartWidth + deltaX;
      newPosX = this.#resizeStartPosX;

      newWidth = Math.max(this.#minViewportWidth, Math.min(newWidth, this.#barWidth - newPosX));
    }

    this.#viewportWidth = newWidth;
    this.#viewportPosX = newPosX;

    this.#view.setViewport(newPosX, newWidth);
    this.#emitZoom();
  };

  #handleResizeUp = () => {
    this.#isResizing = false;
    this.#resizeEdge = null;
    this.#swallowNextClick();
    this.#cancelDrag = null;
    this.#endUserResize();
  };

  #handleWheel = event => {
    if (!event.altKey && !event.shiftKey) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();

    this.#isUserResizing = true;

    const zoomFactor = event.deltaY > 0 ? 1.1 : 0.9;
    const centerX = this.#viewportPosX + this.#viewportWidth / 2;

    let newWidth = this.#viewportWidth * zoomFactor;
    newWidth = Math.max(this.#minViewportWidth, Math.min(newWidth, this.#maxViewportWidth));

    let newPosX = centerX - newWidth / 2;
    newPosX = Math.max(0, Math.min(newPosX, this.#barWidth - newWidth));

    this.#viewportWidth = newWidth;
    this.#viewportPosX = newPosX;

    this.#view.setViewport(newPosX, newWidth);
    this.#emitZoom();

    requestAnimationFrame(() => this.#endUserResize());
  };

  #emitZoom() {
    if (!this.#onZoom) {
      console.warn('[Minimap] onZoom callback not set');

      return;
    }

    const visibleDuration = this.#viewportWidth / this.#scaleFactorX;
    const startTime = this.#viewportPosX / this.#scaleFactorX;
    const endTime = startTime + visibleDuration;

    this.#onZoom({ startTime, endTime, visibleDuration, resizeEdge: this.#resizeEdge });
  }
}
