import { createElement } from '../../../lib';
import { CSS_CLASS } from '../../../config/ui';
import { createWaveform, icon, peaksSource, setIcon } from '../../../ui';
import { LABEL } from '../../../config/constants';

export function createMiniPlayer($parent) {
  let handlers = {};

  const $el = createElement('div', {
    className: 'library-mini-player',
    html: `
      <div class="mini-player-content">
        <button class="button button--sm mini-player-pause" data-tooltip="${LABEL.PAUSE}" aria-label="${LABEL.PAUSE}">
          ${icon('pause-fill')}
        </button>
        <span class="mini-player-track"></span>
        <div class="mini-player-waveform-container"></div>
        <button class="button button--sm mini-player-goto" data-tooltip="${LABEL.GO_TO_TRACK}" aria-label="${LABEL.GO_TO_TRACK}">
          ${icon('arrow-up-circle')}
        </button>
      </div>
    `,
    parent: $parent
  });

  const $track = $el.querySelector('.mini-player-track');
  const $pauseBtn = $el.querySelector('.mini-player-pause');
  const $waveformContainer = $el.querySelector('.mini-player-waveform-container');

  const waveform = createWaveform({ label: LABEL.SEEK, onSeek: time => handlers.onSeek?.(time) });
  $waveformContainer.append(waveform.el);

  $pauseBtn.addEventListener('click', () => handlers.onPause?.());
  $el.querySelector('.mini-player-goto').addEventListener('click', () => handlers.onGoTo?.());

  return {
    el: $el,
    bind(newHandlers) {
      handlers = newHandlers;
    },

    show(trackName) {
      $track.textContent = trackName;
      $el.classList.add(CSS_CLASS.VISIBLE);
    },

    hide() {
      $el.classList.remove(CSS_CLASS.VISIBLE);
    },

    updateState(isPlaying) {
      const $icon = $pauseBtn.querySelector('i');
      setIcon($icon, isPlaying ? 'pause-fill' : 'play-fill');
      const action = isPlaying ? LABEL.PAUSE : LABEL.PLAY;
      $pauseBtn.dataset.tooltip = action;
      $pauseBtn.setAttribute('aria-label', action);
    },

    /**
     * @param {import('../../../lib/audio/peaks').Peaks | null} peaks
     * @param {number} duration - seconds
     */
    setWaveform(peaks, duration) {
      waveform.clearHighlight();
      waveform.setSource(peaks ? peaksSource(peaks) : null, { end: duration || undefined });
    },

    setWaveformProgress(currentTime) {
      waveform.setHighlight(0, currentTime);
    },

    clearWaveform() {
      waveform.clearHighlight();
      waveform.setSource(null);
    },

    destroy() {
      waveform.destroy();
    }
  };
}
