/**
 * SuperZoomPopup - Magnified waveform preview popup; SuperZoomController shows it while
 * SuperZoom is on
 */

import { View } from '../../../../../lib';
import { formatTime } from '../../../../../lib/utils/format';
import { SUPERZOOM } from '../../../../../config/ui';
import { createWaveform } from '../../../../../ui';

export default class SuperZoomPopup extends View {
  #waveform = null;
  #source = null;
  #$cursor = null;
  #$timeLabel = null;
  #$windowLabel = null;
  #isVisible = false;
  #rafId = null;
  #pendingUpdate = null;

  constructor() {
    super(document.body);
  }

  render() {
    this.$node = document.createElement('div');
    this.$node.className = 'superzoom-popup surface surface--floating hide';
    this.$node.innerHTML = `
      <div class="superzoom-header">
        <span class="superzoom-time">00:00.000</span>
        <span class="superzoom-window">±${(SUPERZOOM.windowSize / 2).toFixed(2)}s</span>
      </div>
      <div class="superzoom-canvas-container" style="width: ${SUPERZOOM.popupWidth}px; height: ${SUPERZOOM.popupHeight}px;">
        <div class="superzoom-cursor"></div>
      </div>
    `;

    this.#waveform = createWaveform();
    this.#$cursor = this.$node.querySelector('.superzoom-cursor');
    this.#$cursor.before(this.#waveform.el);
    this.#$timeLabel = this.$node.querySelector('.superzoom-time');
    this.#$windowLabel = this.$node.querySelector('.superzoom-window');
    this.$parent.appendChild(this.$node);
  }

  /**
   * Show popup at cursor position with the clip's waveform around it
   * @param {number} clientX - Mouse X position
   * @param {number} clientY - Mouse Y position
   * @param {number} centerTime - Time in seconds at cursor
   * @param {import('../../../../../ui/waveform/Waveform').WaveformSource} source - the clip's audio
   * @param {number} duration - Clip duration
   * @param {number} trackStartTime - Clip start on the timeline
   * @param {{ top: number, bottom: number } | null} [clip] - the clip's screen edges: the
   *   popup sits above them, clear of the waveform under the cursor
   */
  show(clientX, clientY, centerTime, source, duration, trackStartTime = 0, clip = null) {
    this.#pendingUpdate = {
      clientX,
      clientY,
      centerTime,
      source,
      duration,
      trackStartTime,
      clip
    };

    if (!this.#rafId) {
      this.#rafId = requestAnimationFrame(this.#flush);
    }
  }

  #flush = () => {
    this.#rafId = null;

    if (!this.#pendingUpdate) {
      return;
    }

    const { clientX, clientY, centerTime, source, duration, trackStartTime, clip } =
      this.#pendingUpdate;
    this.#pendingUpdate = null;

    const halfWindow = SUPERZOOM.windowSize / 2;

    const localTime = centerTime - trackStartTime;
    const windowStart = Math.max(0, localTime - halfWindow);
    const windowEnd = Math.min(duration, localTime + halfWindow);
    const windowDuration = windowEnd - windowStart;

    const cursorRatio = windowDuration > 0 ? (localTime - windowStart) / windowDuration : 0.5;
    this.#$cursor.style.left = `${cursorRatio * 100}%`;

    this.#$timeLabel.textContent = formatTime(centerTime, { decimals: 3 });
    this.#$windowLabel.textContent = `±${halfWindow.toFixed(2)}s`;

    if (!this.#isVisible) {
      this.$node.classList.remove('hide');
      this.#isVisible = true;
    }

    if (source !== this.#source) {
      this.#source = source;
      this.#waveform.setSource(source, { start: windowStart, end: windowEnd });
    } else {
      this.#waveform.setRange(windowStart, windowEnd);
    }

    this.#waveform.redraw();
    this.#position(clientX, clientY, clip);
  };

  /**
   * @param {number} clientX
   * @param {number} clientY
   * @param {{ top: number, bottom: number } | null} clip
   */
  #position(clientX, clientY, clip) {
    const rect = this.$node.getBoundingClientRect();
    const viewportWidth = window.innerWidth;
    const viewportHeight = window.innerHeight;
    const gap = 8;

    let left = clientX + SUPERZOOM.offsetX;
    let top = clientY + SUPERZOOM.offsetY;

    // Above the clip; below it only when there is no room above
    if (clip) {
      top = clip.top - rect.height - gap;

      if (top < 10) {
        top = clip.bottom + gap;
      }
    }

    if (left + rect.width > viewportWidth - 10) {
      left = clientX - rect.width - SUPERZOOM.offsetX;
    }

    if (left < 10) {
      left = 10;
    }

    if (top + rect.height > viewportHeight - 10) {
      top = viewportHeight - rect.height - 10;
    }

    if (top < 10) {
      top = 10;
    }

    this.$node.style.left = `${left}px`;
    this.$node.style.top = `${top}px`;
  }

  hide() {
    if (!this.#isVisible) {
      return;
    }

    this.$node.classList.add('hide');
    this.#isVisible = false;
    this.#pendingUpdate = null;

    if (this.#rafId) {
      cancelAnimationFrame(this.#rafId);
      this.#rafId = null;
    }
  }

  getIsVisible() {
    return this.#isVisible;
  }

  onDestroy() {
    this.hide();
    this.#waveform?.destroy();
    this.#waveform = null;
    this.#source = null;
    this.#$cursor = null;

    super.onDestroy();
  }
}
