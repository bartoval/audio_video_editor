import { formatTime } from '../../../lib';
import { placeBeside } from '../../../ui';

/** Px under the pointer's hot spot the box keeps clear of, so the arrow does not cover it */
const POINTER_HEIGHT = 7;

/**
 * TimeTooltip - Centralized tooltip for navigator time display
 * Shows current time position, and track details when hovering over a track
 */
export default class TimeTooltip {
  #$tooltip = null;
  #$tooltipTitle = null;
  #$tooltipCurrent = null;
  #$tooltipStart = null;
  #$tooltipEnd = null;
  #$tooltipDuration = null;
  #isVisible = false;
  /** Bottom edge of the hovered clip on screen, or null away from clips */
  #clipBottom = null;

  constructor() {
    this.#create();
  }

  #create() {
    this.#$tooltip = document.createElement('div');
    this.#$tooltip.className = 'time-tooltip surface surface--floating';
    // Compact chip: the time first; on a clip, a second line with its name and range.
    this.#$tooltip.innerHTML = `
      <div class="tooltip-current-row"><span class="tooltip-current"></span></div>
      <div class="tooltip-details">
        <span class="tooltip-title"></span>
        <span class="tooltip-range"><span class="tooltip-start"></span>–<span class="tooltip-end"></span> · <span class="tooltip-duration"></span></span>
      </div>
    `;
    document.body.appendChild(this.#$tooltip);

    this.#$tooltipTitle = this.#$tooltip.querySelector('.tooltip-title');
    this.#$tooltipCurrent = this.#$tooltip.querySelector('.tooltip-current');
    this.#$tooltipStart = this.#$tooltip.querySelector('.tooltip-start');
    this.#$tooltipEnd = this.#$tooltip.querySelector('.tooltip-end');
    this.#$tooltipDuration = this.#$tooltip.querySelector('.tooltip-duration');
  }

  /**
   * Show tooltip with time only (ruler/markers hover)
   * @param {number} time - Current time in seconds
   * @param {number} clientX - Mouse X position
   * @param {number} clientY - Mouse Y position
   */
  showTime(time, clientX, clientY) {
    this.#$tooltipTitle.textContent = '';
    this.#$tooltipCurrent.textContent = formatTime(time, { decimals: 3 });
    this.#$tooltip.classList.add('time-only');
    this.#clipBottom = null;

    this.#show();
    this.#position(clientX, clientY);
  }

  /**
   * Show tooltip with track details
   * @param {Object} track - Track object with getLabel, getStart, getEnd, getDuration
   * @param {number} time - Current time in seconds
   * @param {number} clientX - Mouse X position
   * @param {number} clientY - Mouse Y position
   * @param {number | null} [clipBottom] - the clip's bottom edge on screen: the tooltip goes
   *   below it, clear of the waveform (and of the SuperZoom popup above the clip)
   */
  showTrack(track, time, clientX, clientY, clipBottom = null) {
    this.#clipBottom = clipBottom;
    this.#$tooltipTitle.textContent = track.getLabel() || 'Track';
    this.#$tooltipCurrent.textContent = formatTime(time, { decimals: 3 });
    this.#$tooltipStart.textContent = formatTime(track.getStart(), { decimals: 3 });
    this.#$tooltipEnd.textContent = formatTime(track.getEnd(), { decimals: 3 });
    this.#$tooltipDuration.textContent = formatTime(track.getDuration(), { decimals: 3 });
    this.#$tooltip.classList.remove('time-only');

    this.#show();
    this.#position(clientX, clientY);
  }

  /**
   * Update position without changing content
   * @param {number} clientX - Mouse X position
   * @param {number} clientY - Mouse Y position
   */
  updatePosition(clientX, clientY) {
    this.#position(clientX, clientY);
  }

  /**
   * Hide tooltip
   */
  hide() {
    this.#$tooltip.classList.remove('visible');
    this.#isVisible = false;
  }

  /**
   * Check if tooltip is visible
   */
  isVisible() {
    return this.#isVisible;
  }

  /**
   * Under the pointer, or under the clip it reads, and inside the window, as every floating box
   * (measured while shown: hidden it has no size)
   */
  #position(clientX, clientY) {
    const bottom = this.#clipBottom ?? clientY + POINTER_HEIGHT;
    const { left, top } = placeBeside(
      { left: clientX, top: clientY, width: 0, height: bottom - clientY },
      { width: this.#$tooltip.offsetWidth, height: this.#$tooltip.offsetHeight },
      { placement: 'bottom', gap: 8 }
    );

    this.#$tooltip.style.left = `${left}px`;
    this.#$tooltip.style.top = `${top}px`;
  }

  #show() {
    this.#$tooltip.classList.add('visible');
    this.#isVisible = true;
  }

  destroy() {
    this.#$tooltip?.remove();
    this.#$tooltip = null;
    this.#$tooltipTitle = null;
    this.#$tooltipCurrent = null;
    this.#$tooltipStart = null;
    this.#$tooltipEnd = null;
    this.#$tooltipDuration = null;
  }
}
