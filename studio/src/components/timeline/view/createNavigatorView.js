// @ts-check

import { effect } from '../../../lib/signal';
import { formatShortcut, getNavigatorX } from '../../../lib';
import { LABEL, TRACKS } from '../../../config/constants';
import { icon } from '../../../ui';

// A Firefox notch is 3 lines: ~33px per line makes it zoom like a Chrome notch (100px)
const LINE_HEIGHT_PX = 33;
const PAGE_HEIGHT_PX = 800;

/**
 * Wheel delta in pixels whatever the device reports: Firefox sends mouse wheels in
 * lines (deltaY 3 per notch), so summing raw values made zoom ~30x slower there.
 * @param {WheelEvent} event
 * @returns {number}
 */
export function wheelDeltaInPixels(event) {
  if (event.deltaMode === WheelEvent.DOM_DELTA_LINE) {
    return event.deltaY * LINE_HEIGHT_PX;
  }

  if (event.deltaMode === WheelEvent.DOM_DELTA_PAGE) {
    return event.deltaY * PAGE_HEIGHT_PX;
  }

  return event.deltaY;
}

/**
 * @typedef {Object} NavigatorHover
 * @property {number} x - px from the lanes' left edge
 * @property {number} clientX
 * @property {number} clientY
 * @property {string | null} zoneId - the clip under the pointer
 * @property {number} clipBottom - that clip's bottom edge on screen
 *
 * @typedef {Object} NavigatorViewOptions
 * @property {import('../../../lib/signal').ReadonlySignal<boolean>} snap - snapping on
 * @property {import('../../../lib/signal').ReadonlySignal<boolean>} superZoom - SuperZoom on
 * @property {() => void} onSnapToggle
 * @property {() => void} onSuperZoomToggle
 * @property {(action: 'in' | 'out' | 'fit') => void} onZoom - a zoom button
 * @property {(deltaPx: number) => void} onWheelZoom - Ctrl/⌘ + wheel, summed once a frame
 * @property {(hover: NavigatorHover | null) => void} onHover - the pointer over the lanes, or
 *   null when it leaves them or is over the minimap
 * @property {(area: { nav: HTMLElement, timeline: HTMLElement }) => void} fillLanes - puts the
 *   lanes in `nav`, before the minimap goes at their foot; the playhead line runs down `timeline`
 */

/**
 * The timeline: a fixed tool bar (the clip tools go first in it), then the lanes, with the
 * minimap at their foot.
 * @param {HTMLElement} $parent
 * @param {NavigatorViewOptions} options
 */
export function createNavigatorView($parent, options) {
  const timeline = document.createElement('div');
  timeline.className = 'timeline surface surface--window';
  timeline.innerHTML = `
    <div class="timeline-dock" role="toolbar" aria-label="${LABEL.TIMELINE_TOOLS}" data-testid="timeline-dock">
      <div class="toolbar-group timeline-options" role="group" aria-label="${LABEL.TIMELINE_OPTIONS}">
        <button type="button" class="button button--ghost toolbar-btn" data-option="snap" data-tooltip="${LABEL.TOOLBAR_SNAP}">
          ${icon('magnet')}<span class="toolbar-btn__label">${LABEL.SNAP}</span>
        </button>
        <button type="button" class="button button--ghost toolbar-btn" data-option="superzoom" data-tooltip="${LABEL.TOOLBAR_SUPERZOOM}" aria-label="${LABEL.SUPERZOOM}">
          ${icon('search')}
        </button>
      </div>
      <div class="timeline-zoom" role="group" aria-label="${LABEL.ZOOM}">
        <button type="button" class="button button--icon timeline-zoom__btn" data-zoom="out" data-tooltip="${LABEL.ZOOM_OUT_HINT(formatShortcut('Mod', '−'))}" aria-label="${LABEL.ZOOM_OUT}">
          ${icon('dash-lg')}
        </button>
        <button type="button" class="button timeline-zoom__btn timeline-zoom__fit" data-zoom="fit" data-tooltip="${LABEL.ZOOM_FIT_HINT(formatShortcut('Mod', '0'))}">${LABEL.ZOOM_FIT}</button>
        <button type="button" class="button button--icon timeline-zoom__btn" data-zoom="in" data-tooltip="${LABEL.ZOOM_IN_HINT(formatShortcut('Mod', '+'))}" aria-label="${LABEL.ZOOM_IN}">
          ${icon('plus-lg')}
        </button>
      </div>
    </div>
    <div class="navigator" data-testid="navigator-root"></div>
  `;
  $parent.append(timeline);

  const dock = /** @type {HTMLElement} */ (timeline.querySelector('.timeline-dock'));
  // Its children (playhead, cursor line) position from its top edge: the dock stays outside
  const nav = /** @type {HTMLElement} */ (timeline.querySelector('.navigator'));
  options.fillLanes({ nav, timeline });
  const minimap = document.createElement('div');
  minimap.className = 'minimap-container';
  nav.append(minimap);

  const $snap = /** @type {HTMLElement} */ (dock.querySelector('[data-option="snap"]'));
  const $superZoom = /** @type {HTMLElement} */ (dock.querySelector('[data-option="superzoom"]'));

  dock.addEventListener('click', event => {
    const $target = /** @type {HTMLElement} */ (event.target);
    const zoom = $target.closest('[data-zoom]')?.getAttribute('data-zoom');
    const option = $target.closest('[data-option]')?.getAttribute('data-option');

    if (zoom === 'in' || zoom === 'out' || zoom === 'fit') options.onZoom(zoom);
    else if (option === 'snap') options.onSnapToggle();
    else if (option === 'superzoom') options.onSuperZoomToggle();
  });

  // Snap and SuperZoom apply to every clip: always shown, in step with the shortcuts
  const dispose = effect(() => {
    const snap = options.snap.get();
    const superZoom = options.superZoom.get();

    $snap.classList.toggle('active', snap);
    $snap.setAttribute('aria-pressed', String(snap));
    $superZoom.classList.toggle('active', superZoom);
    $superZoom.setAttribute('aria-pressed', String(superZoom));
  });

  let wheelDelta = 0;
  /** @type {number | null} */
  let wheelFrame = null;

  /** @param {WheelEvent} event - Ctrl/⌘ + wheel zooms the timeline, not the page */
  const handleWheel = event => {
    if (!event.ctrlKey && !event.metaKey) return;

    event.preventDefault();
    wheelDelta += wheelDeltaInPixels(event);
    wheelFrame ??= requestAnimationFrame(() => {
      wheelFrame = null;
      const delta = wheelDelta;
      wheelDelta = 0;
      if (delta !== 0) options.onWheelZoom(delta);
    });
  };

  let lastHover = -Infinity;

  /** @param {MouseEvent} event */
  const handleMouseMove = event => {
    const now = performance.now();
    if (now - lastHover < TRACKS.TOOLTIP_THROTTLE_MS) return;
    lastHover = now;

    const $target = /** @type {HTMLElement} */ (event.target);
    if ($target.closest('.minimap-container')) {
      options.onHover(null);
      return;
    }

    const $zone = $target.closest('[data-zone-id]');
    const $clip = $zone?.closest('.track-content') ?? $zone;

    options.onHover({
      x: getNavigatorX(event, nav),
      clientX: event.clientX,
      clientY: event.clientY,
      zoneId: $zone?.getAttribute('data-zone-id') ?? null,
      clipBottom: $clip?.getBoundingClientRect().bottom ?? 0
    });
  };

  const handleMouseLeave = () => options.onHover(null);

  nav.addEventListener('wheel', handleWheel, { passive: false });
  nav.addEventListener('mousemove', handleMouseMove);
  nav.addEventListener('mouseleave', handleMouseLeave);

  return {
    /** The tool bar: the clip tools go first in it */
    dock,
    /** Where the minimap goes, under the lanes */
    minimap,

    destroy() {
      dispose();
      if (wheelFrame !== null) cancelAnimationFrame(wheelFrame);
      nav.removeEventListener('wheel', handleWheel);
      nav.removeEventListener('mousemove', handleMouseMove);
      nav.removeEventListener('mouseleave', handleMouseLeave);
      timeline.remove();
    }
  };
}
