import { View } from '../../../../../lib';
import { startDrag } from '../../../../../ui';
import { DEFAULT_FADE_CURVE, fadeGain } from '../../../../../project/fades';

const DEFAULT_FADE_DURATION = 0;
const MIN_FADE_DURATION = 0;
/** Points drawn along a fade curve */
const CURVE_POINTS = 32;

/**
 * The fade drawn in a 1x1 box stretched over its overlay: the shade covers what the fade
 * takes away (above the gain curve), the line is the gain. A fade-out is the fade-in mirrored.
 * @param {import('../../../../../project/fades').FadeCurve} curve
 * @param {'in' | 'out'} side
 */
const fadeShape = (curve, side) => {
  const points = [];

  for (let i = 0; i <= CURVE_POINTS; i++) {
    const x = i / CURVE_POINTS;
    const gain = fadeGain(curve, side === 'in' ? x : 1 - x);
    points.push(`${x.toFixed(4)},${(1 - gain).toFixed(4)}`);
  }

  const line = `M${points.join(' L')}`;

  return { line, shade: `${line} L1,0 L0,0 Z` };
};

/**
 * @param {'in' | 'out'} side
 * @returns {HTMLDivElement}
 */
const createOverlay = side => {
  const $overlay = document.createElement('div');
  $overlay.className = `fade-overlay fade-overlay-${side}`;
  $overlay.innerHTML = `
    <svg viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
      <path class="fade-overlay__shade"></path>
      <path class="fade-overlay__line" vector-effect="non-scaling-stroke"></path>
    </svg>`;

  return $overlay;
};

/**
 * FadeHandles - Triangle handles for fade in/out on tracks
 * Positioned at top corners, drag horizontally to set fade duration
 */
export default class FadeHandles extends View {
  #fadeInDuration = DEFAULT_FADE_DURATION;
  #fadeOutDuration = DEFAULT_FADE_DURATION;
  #trackDuration = 0;
  #trackWidth = 0;
  #fadeInCurve = DEFAULT_FADE_CURVE;
  #fadeOutCurve = DEFAULT_FADE_CURVE;
  #$fadeIn = null;
  #$fadeOut = null;
  #$fadeInOverlay = null;
  #$fadeOutOverlay = null;
  #isDragging = false;
  #dragType = null;
  #dragStartX = 0;
  #dragStartDuration = 0;
  /** @type {(() => void) | null} */
  #cancelDrag = null;

  onFadeChange = null;

  constructor(config, $parent, callbacks = {}) {
    super($parent);
    this.id = config.id;
    this.#trackDuration = config.duration || 0;
    this.#fadeInDuration = config.fadeIn || DEFAULT_FADE_DURATION;
    this.#fadeOutDuration = config.fadeOut || DEFAULT_FADE_DURATION;
    this.#fadeInCurve = config.fadeInCurve || DEFAULT_FADE_CURVE;
    this.#fadeOutCurve = config.fadeOutCurve || DEFAULT_FADE_CURVE;
    this.onFadeChange = callbacks.onFadeChange || (() => {});
    this.mount();
  }

  render() {
    this.#$fadeIn = document.createElement('div');
    this.#$fadeIn.className = 'fade-handle fade-handle-in';
    this.#$fadeIn.setAttribute('data-zone-id', this.id);
    this.#$fadeIn.setAttribute('data-fade-type', 'in');
    this.#$fadeIn.style.left = '0px';
    this.$parent.appendChild(this.#$fadeIn);

    this.#$fadeOut = document.createElement('div');
    this.#$fadeOut.className = 'fade-handle fade-handle-out';
    this.#$fadeOut.setAttribute('data-zone-id', this.id);
    this.#$fadeOut.setAttribute('data-fade-type', 'out');
    this.#$fadeOut.style.right = '0px';
    this.$parent.appendChild(this.#$fadeOut);

    this.#$fadeInOverlay = createOverlay('in');
    this.$parent.appendChild(this.#$fadeInOverlay);

    this.#$fadeOutOverlay = createOverlay('out');
    this.$parent.appendChild(this.#$fadeOutOverlay);

    this.#drawCurve(this.#$fadeInOverlay, this.#fadeInCurve, 'in');
    this.#drawCurve(this.#$fadeOutOverlay, this.#fadeOutCurve, 'out');
    this.#updateOverlays();
  }

  onMount() {
    this.#$fadeIn.addEventListener('pointerdown', this.#handlePointerDown);
    this.#$fadeOut.addEventListener('pointerdown', this.#handlePointerDown);
  }

  updateLayout(trackWidth, trackDuration) {
    this.#trackWidth = trackWidth;
    this.#trackDuration = trackDuration;
    this.#updateOverlays();
  }

  setFadeIn(duration) {
    this.#fadeInDuration = Math.max(MIN_FADE_DURATION, duration);
    this.#updateOverlays();
  }

  setFadeOut(duration) {
    this.#fadeOutDuration = Math.max(MIN_FADE_DURATION, duration);
    this.#updateOverlays();
  }

  /**
   * @param {import('../../../../../project/fades').FadeCurve} fadeInCurve
   * @param {import('../../../../../project/fades').FadeCurve} fadeOutCurve
   */
  setCurves(fadeInCurve, fadeOutCurve) {
    if (fadeInCurve !== this.#fadeInCurve) {
      this.#fadeInCurve = fadeInCurve;
      this.#drawCurve(this.#$fadeInOverlay, fadeInCurve, 'in');
    }

    if (fadeOutCurve !== this.#fadeOutCurve) {
      this.#fadeOutCurve = fadeOutCurve;
      this.#drawCurve(this.#$fadeOutOverlay, fadeOutCurve, 'out');
    }
  }

  /**
   * @param {HTMLElement} $overlay
   * @param {import('../../../../../project/fades').FadeCurve} curve
   * @param {'in' | 'out'} side
   */
  #drawCurve($overlay, curve, side) {
    const { line, shade } = fadeShape(curve, side);
    $overlay.querySelector('.fade-overlay__shade')?.setAttribute('d', shade);
    $overlay.querySelector('.fade-overlay__line')?.setAttribute('d', line);
  }

  getFadeIn() {
    return this.#fadeInDuration;
  }

  getFadeOut() {
    return this.#fadeOutDuration;
  }

  #updateOverlays() {
    if (this.#trackWidth <= 0 || this.#trackDuration <= 0) {
      return;
    }

    const pixelsPerSecond = this.#trackWidth / this.#trackDuration;

    const fadeInWidth = this.#fadeInDuration * pixelsPerSecond;
    this.#$fadeInOverlay.style.width = `${fadeInWidth}px`;
    this.#$fadeIn.style.left = `${fadeInWidth}px`;

    const fadeOutWidth = this.#fadeOutDuration * pixelsPerSecond;
    this.#$fadeOutOverlay.style.width = `${fadeOutWidth}px`;
    this.#$fadeOut.style.right = `${fadeOutWidth}px`;
  }

  #handlePointerDown = event => {
    event.preventDefault();
    event.stopPropagation();

    this.#isDragging = true;
    this.#dragType = event.currentTarget.getAttribute('data-fade-type');
    this.#dragStartX = event.clientX;
    this.#dragStartDuration =
      this.#dragType === 'in' ? this.#fadeInDuration : this.#fadeOutDuration;

    this.#cancelDrag = startDrag(event, {
      onMove: this.#handleMove,
      onEnd: this.#handleEnd,
      cursor: 'ew-resize'
    });
  };

  #handleMove = event => {
    if (!this.#isDragging || this.#trackWidth <= 0) {
      return;
    }

    const deltaX = event.clientX - this.#dragStartX;
    const pixelsPerSecond = this.#trackWidth / this.#trackDuration;
    const deltaDuration = deltaX / pixelsPerSecond;

    if (this.#dragType === 'in') {
      const newDuration = Math.max(MIN_FADE_DURATION, this.#dragStartDuration + deltaDuration);
      const maxFadeIn = this.#trackDuration - this.#fadeOutDuration;
      this.#fadeInDuration = Math.min(newDuration, maxFadeIn);
    } else {
      const newDuration = Math.max(MIN_FADE_DURATION, this.#dragStartDuration - deltaDuration);
      const maxFadeOut = this.#trackDuration - this.#fadeInDuration;
      this.#fadeOutDuration = Math.min(newDuration, maxFadeOut);
    }

    this.#updateOverlays();
  };

  #handleEnd = () => {
    if (this.#isDragging) {
      this.onFadeChange({
        type: this.#dragType,
        fadeIn: this.#fadeInDuration,
        fadeOut: this.#fadeOutDuration
      });
    }

    this.#isDragging = false;
    this.#dragType = null;
    this.#cancelDrag = null;
  };

  onDestroy() {
    this.#$fadeIn?.removeEventListener('pointerdown', this.#handlePointerDown);
    this.#$fadeOut?.removeEventListener('pointerdown', this.#handlePointerDown);
    this.#cancelDrag?.();
    super.onDestroy();
  }
}
