/** Timer factory - displays current time, duration, and aspect ratio */
import { LABEL } from '../../../config/constants';
import { createElement } from '../../../lib';
import { formatAspectRatio, formatTime } from '../../../lib/utils/format';

/** The clock's time: mm:ss.cc */
const formatClock = time => formatTime(time, { decimals: 2 });

export function createTimer($parent) {
  let lastTimeFormatted = '';

  const $el = createElement('div', {
    className: 'split',
    // A timer is not read aloud as it changes (its implicit aria-live is off): it runs while playing
    attributes: { role: 'timer' },
    html: `
      <span data-ref="ratio" class="ratio-badge" aria-label="${LABEL.ASPECT_RATIO}" hidden></span>
      <div class="timer-display">
        <span data-ref="time" class="timer-current" aria-label="${LABEL.CURRENT_TIME}">--:--.--</span>
        <span data-ref="duration" class="timer-duration" aria-label="${LABEL.TOTAL_DURATION}">/ --:--.--</span>
      </div>
    `,
    parent: $parent
  });

  const $ratio = $el.querySelector('[data-ref="ratio"]');
  const $time = $el.querySelector('[data-ref="time"]');
  const $duration = $el.querySelector('[data-ref="duration"]');

  return {
    el: $el,

    setState(state) {
      if (state.currentTime !== undefined) {
        const formatted = formatClock(state.currentTime);

        if (formatted !== lastTimeFormatted) {
          lastTimeFormatted = formatted;
          $time.textContent = formatted;
        }
      }

      if (state.duration !== undefined) {
        $duration.textContent = '/ ' + formatClock(state.duration);
      }

      if (state.aspectRatio !== undefined) {
        $ratio.textContent = formatAspectRatio(state.aspectRatio);
        // No video, no aspect ratio to show
        $ratio.hidden = !$ratio.textContent;
      }
    },

    destroy() {
      $el.remove();
    }
  };
}
