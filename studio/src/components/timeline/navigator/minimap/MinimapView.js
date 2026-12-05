import { LABEL } from '../../../../config/constants';
import { View, applyTransform3d, formatShortcut } from '../../../../lib';

/** Pure view for Minimap - handles DOM rendering and user interactions */
export default class MinimapView extends View {
  #$track = null;
  #$rulerContainer = null;
  #$markersContainer = null;
  #$viewport = null;
  #$playhead = null;
  #$handleLeft = null;
  #$handleRight = null;

  #onTrackClick = null;
  #onViewportDragStart = null;
  #onResizeStart = null;
  #onWheel = null;
  #onKey = null;

  constructor($parent, callbacks = {}) {
    super($parent);

    this.#onTrackClick = callbacks.onTrackClick || (() => {});
    this.#onViewportDragStart = callbacks.onViewportDragStart || (() => {});
    this.#onResizeStart = callbacks.onResizeStart || (() => {});
    this.#onWheel = callbacks.onWheel || (() => {});
    this.#onKey = callbacks.onKey || (() => {});

    this.mount();
  }

  render() {
    this.$node = document.createElement('div');
    this.$node.className = 'minimap';
    this.$node.dataset.testid = 'minimap';

    this.#$track = document.createElement('div');
    this.#$track.className = 'minimap-track';

    this.#$rulerContainer = document.createElement('div');
    this.#$rulerContainer.className = 'minimap-ruler';

    this.#$markersContainer = document.createElement('div');
    this.#$markersContainer.className = 'minimap-markers';

    this.#$viewport = document.createElement('div');
    this.#$viewport.className = 'minimap-viewport';
    this.#$viewport.setAttribute('role', 'slider');
    this.#$viewport.setAttribute('aria-label', LABEL.TIMELINE_VIEWPORT);
    this.#$viewport.setAttribute('tabindex', '0');
    this.#$viewport.setAttribute('aria-valuemin', '0');
    this.#$viewport.dataset.tooltip = LABEL.TIMELINE_SCROLL_HINT(
      formatShortcut('Mod', 'Shift', '←/→')
    );

    this.#$handleLeft = document.createElement('div');
    this.#$handleLeft.className = 'grab minimap-handle minimap-handle-left';
    this.#$handleLeft.setAttribute('aria-label', LABEL.RESIZE_LEFT);

    this.#$handleRight = document.createElement('div');
    this.#$handleRight.className = 'grab minimap-handle minimap-handle-right';
    this.#$handleRight.setAttribute('aria-label', LABEL.RESIZE_RIGHT);

    this.#$playhead = document.createElement('div');
    this.#$playhead.className = 'minimap-playhead';

    this.#$viewport.appendChild(this.#$handleLeft);
    this.#$viewport.appendChild(this.#$handleRight);

    this.#$track.appendChild(this.#$rulerContainer);
    this.#$track.appendChild(this.#$markersContainer);
    this.#$track.appendChild(this.#$viewport);
    this.#$track.appendChild(this.#$playhead);

    this.$node.appendChild(this.#$track);
    this.$parent.appendChild(this.$node);
  }

  onMount() {
    this.#$track.addEventListener('pointerdown', this.#handlePointerDown);
    this.#$track.addEventListener('click', this.#handleClick);
    this.#$track.addEventListener('wheel', this.#handleWheel, { passive: false });
    this.#$viewport.addEventListener('keydown', this.#handleKey);
  }

  onDestroy() {
    this.#$track?.removeEventListener('pointerdown', this.#handlePointerDown);
    this.#$track?.removeEventListener('click', this.#handleClick);
    this.#$track?.removeEventListener('wheel', this.#handleWheel);
    this.#$viewport?.removeEventListener('keydown', this.#handleKey);

    super.onDestroy();
  }

  getRulerContainer() {
    return this.#$rulerContainer;
  }

  getTrackWidth() {
    return this.#$track?.offsetWidth || 0;
  }

  setViewport(posX, width) {
    this.#$viewport.style.left = `${posX}px`;
    this.#$viewport.style.width = `${width}px`;
  }

  /**
   * The part of the timeline in view, for assistive technology: where it starts, in seconds,
   * and as words
   * @param {number} start - seconds
   * @param {number} total - seconds
   * @param {string} text - e.g. "0:12–0:45 of 3:55"
   */
  setRange(start, total, text) {
    this.#$viewport.setAttribute('aria-valuenow', String(Math.round(start)));
    this.#$viewport.setAttribute('aria-valuemax', String(Math.round(total)));
    this.#$viewport.setAttribute('aria-valuetext', text);
  }

  setPlayhead(posX) {
    applyTransform3d(this.#$playhead, posX, 0, 0);
  }

  renderMarkers(markers, scaleFactorX) {
    const $fragment = document.createDocumentFragment();

    markers.forEach(marker => {
      const $marker = document.createElement('div');
      $marker.className = 'minimap-marker';
      $marker.style.left = `${marker.time * scaleFactorX}px`;
      $fragment.appendChild($marker);
    });

    this.#$markersContainer.replaceChildren($fragment);
  }

  getClickPosition(clientX) {
    const rect = this.#$track.getBoundingClientRect();

    return clientX - rect.left;
  }

  #handleClick = event => {
    this.#onTrackClick(event);
  };

  /** An edge pressed, its grab area included (the element hit, not its drawn box), zooms */
  #handlePointerDown = event => {
    const edge =
      event.target === this.#$handleLeft
        ? 'left'
        : event.target === this.#$handleRight
          ? 'right'
          : null;

    if (edge) {
      this.#onResizeStart(event, edge);

      return;
    }

    this.#onViewportDragStart(event, this.getClickPosition(event.clientX));
  };

  #handleWheel = event => {
    this.#onWheel(event);
  };

  #handleKey = event => {
    this.#onKey(event);
  };
}
