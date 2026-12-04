/**
 * SuperZoomController - Shows the SuperZoom popup while hovering a track, any track: the mode
 * is global, like its toggle. The popup reads the window it needs straight from the clip's
 * waveform source.
 */

import * as SuperZoomService from '../../../../../services/SuperZoomService';
import SuperZoomPopup from '../views/SuperZoomPopup';

export default class SuperZoomController {
  #$target = null;
  #source = null;
  #getTrackInfo = null;
  #getTimeFromClientX = null;
  #isHovering = false;
  #unsubscribe = null;
  #rafId = null;
  #pendingEvent = null;

  /**
   * @param {HTMLElement} $target - Element to attach mouse listeners (zone-content)
   * @param {import('../../../../../ui/waveform/Waveform').WaveformSource} source - the clip's audio
   * @param {Function} getTrackInfo - Returns { startTime, duration }
   */
  constructor($target, source, getTrackInfo) {
    this.#$target = $target;
    this.#source = source;
    this.#getTrackInfo = getTrackInfo;

    this.#$target.addEventListener('mouseenter', this.#handleMouseEnter);
    this.#$target.addEventListener('mouseleave', this.#handleMouseLeave);
    this.#$target.addEventListener('mousemove', this.#handleMouseMove);
    this.#unsubscribe = SuperZoomService.onChange(this.#handleServiceChange);
  }

  #handleServiceChange = state => {
    if (!state.isEnabled && this.#isHovering) {
      this.#hidePopup();
    }
  };

  #handleMouseEnter = event => {
    this.#isHovering = true;
    this.#handleMouseMove(event);
  };

  #handleMouseLeave = () => {
    this.#isHovering = false;
    this.#hidePopup();
  };

  #handleMouseMove = event => {
    if (!SuperZoomService.isActive() || !this.#isHovering) {
      return;
    }

    this.#pendingEvent = event;

    if (!this.#rafId) {
      this.#rafId = requestAnimationFrame(this.#flushMouseMove);
    }
  };

  #flushMouseMove = () => {
    this.#rafId = null;

    const event = this.#pendingEvent;
    this.#pendingEvent = null;
    const trackInfo = event && this.#getTrackInfo();
    const centerTime = trackInfo && this.#getTimeFromClientX?.(event.clientX);

    // SuperZoom may have been turned off since the move
    if (
      centerTime === null ||
      centerTime === undefined ||
      !trackInfo ||
      !SuperZoomService.isActive()
    ) {
      return;
    }

    const popup = SuperZoomService.getOrCreatePopup(SuperZoomPopup);
    SuperZoomService.setActiveController(this);
    const $clip = this.#$target.closest('.track-content') ?? this.#$target;
    const { top, bottom } = $clip.getBoundingClientRect();

    popup.show(
      event.clientX,
      event.clientY,
      centerTime,
      this.#source,
      trackInfo.duration,
      trackInfo.startTime,
      { top, bottom }
    );
  };

  /** @param {Function} fn */
  setTimeCalculator(fn) {
    this.#getTimeFromClientX = fn;
  }

  #hidePopup() {
    SuperZoomService.hidePopupFor(this);

    if (this.#rafId) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }

    this.#pendingEvent = null;
  }

  destroy() {
    this.#hidePopup();
    this.#unsubscribe?.();
    this.#unsubscribe = null;

    this.#$target.removeEventListener('mouseenter', this.#handleMouseEnter);
    this.#$target.removeEventListener('mouseleave', this.#handleMouseLeave);
    this.#$target.removeEventListener('mousemove', this.#handleMouseMove);

    this.#$target = null;
    this.#source = null;
    this.#getTrackInfo = null;
  }
}
