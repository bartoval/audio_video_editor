/** Playback buttons factory - play/pause/stop/skip controls */
import { createElement, createIconButton, togglePair } from '../../../lib';
import { CSS_CLASS, PLAYBACK } from '../../../config/ui';
import { LABEL } from '../../../config/constants';

const { SKIP_SECONDS } = PLAYBACK;

export function createPlaybackButtons($parent) {
  let handlers = {};
  let isPlaying = false;
  let isLoopActive = false;
  let hasMarkers = false;

  const $container = createElement('div', {
    className: 'transport-buttons',
    parent: $parent
  });

  const $el = createElement('div', {
    className: 'transport-group',
    attrs: { role: 'group', 'aria-label': LABEL.PLAYBACK_CONTROLS },
    parent: $container
  });

  const handleClick = callback => event => {
    event.preventDefault();
    event.stopPropagation();
    callback();
  };

  createIconButton({
    variant: 'ghost',
    icon: 'skip-start-fill',
    tooltip: LABEL.REWIND,
    attrs: { 'aria-label': LABEL.REWIND },
    onClick: handleClick(() => handlers.onRewind?.()),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    icon: 'skip-backward-fill',
    tooltip: LABEL.SKIP_BACK(SKIP_SECONDS),
    attrs: { 'aria-label': LABEL.SKIP_BACK(SKIP_SECONDS) },
    onClick: handleClick(() => handlers.onSkipBack?.(SKIP_SECONDS)),
    parent: $el
  });

  const $playBtn = createIconButton({
    variant: 'primary',
    size: 'lg',
    icon: 'play-fill',
    tooltip: LABEL.PLAY,
    attrs: { 'aria-label': LABEL.PLAY },
    onClick: handleClick(() => handlers.onPlay?.()),
    parent: $el
  });

  const $pauseBtn = createIconButton({
    variant: 'primary',
    size: 'lg',
    icon: 'pause-fill',
    tooltip: LABEL.PAUSE,
    attrs: { 'aria-label': LABEL.PAUSE },
    onClick: handleClick(() => handlers.onPause?.()),
    parent: $el
  });
  $pauseBtn.classList.add(CSS_CLASS.HIDE);
  $playBtn.classList.add('transport-play');
  $pauseBtn.classList.add('transport-play');

  createIconButton({
    variant: 'ghost',
    icon: 'stop-fill',
    tooltip: LABEL.STOP,
    attrs: { 'aria-label': LABEL.STOP },
    onClick: handleClick(() => handlers.onStop?.()),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    icon: 'skip-forward-fill',
    tooltip: LABEL.SKIP_FORWARD(SKIP_SECONDS),
    attrs: { 'aria-label': LABEL.SKIP_FORWARD(SKIP_SECONDS) },
    onClick: handleClick(() => handlers.onSkipForward?.(SKIP_SECONDS)),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    icon: 'skip-end-fill',
    tooltip: LABEL.GO_TO_END,
    attrs: { 'aria-label': LABEL.GO_TO_END },
    onClick: handleClick(() => handlers.onFastForward?.()),
    parent: $el
  });

  const $markerGroup = createElement('div', {
    className: 'transport-group transport-group--markers',
    attrs: { role: 'group', 'aria-label': LABEL.MARKER_NAVIGATION },
    parent: $container
  });

  const $prevMarkerBtn = createIconButton({
    variant: 'ghost',
    icon: 'chevron-bar-left',
    tooltip: LABEL.PREVIOUS_MARKER_HINT,
    attrs: { 'aria-label': LABEL.PREVIOUS_MARKER, disabled: true },
    onClick: handleClick(() => handlers.onMarkerPrevious?.()),
    parent: $markerGroup
  });

  const $nextMarkerBtn = createIconButton({
    variant: 'ghost',
    icon: 'chevron-bar-right',
    tooltip: LABEL.NEXT_MARKER_HINT,
    attrs: { 'aria-label': LABEL.NEXT_MARKER, disabled: true },
    onClick: handleClick(() => handlers.onMarkerNext?.()),
    parent: $markerGroup
  });

  const $loopBtn = createIconButton({
    variant: 'ghost',
    icon: 'repeat',
    tooltip: LABEL.LOOP_MARKERS_HINT,
    attrs: { 'aria-label': LABEL.LOOP_MARKERS, disabled: true },
    onClick: handleClick(() => handlers.onLoopToggle?.()),
    parent: $markerGroup
  });

  const updateMarkerButtons = () => {
    $prevMarkerBtn.disabled = !hasMarkers;
    $nextMarkerBtn.disabled = !hasMarkers;
    $loopBtn.disabled = !hasMarkers;
    $loopBtn.classList.toggle('active', isLoopActive);
  };

  const updateButtons = () => {
    if (isPlaying) {
      togglePair($pauseBtn, $playBtn);
    } else {
      togglePair($playBtn, $pauseBtn);
    }
  };

  return {
    el: $container,

    bind(newHandlers) {
      handlers = newHandlers;
    },

    setState(state) {
      if (state.isPlaying !== undefined) {
        isPlaying = state.isPlaying;
        updateButtons();
      }

      if (state.disabled !== undefined) {
        const buttons = $el.querySelectorAll('button');
        buttons.forEach(btn => {
          btn.disabled = state.disabled;
        });
      }

      if (state.hasMarkers !== undefined) {
        hasMarkers = state.hasMarkers;
        updateMarkerButtons();
      }

      if (state.isLoopActive !== undefined) {
        isLoopActive = state.isLoopActive;
        updateMarkerButtons();
      }
    },

    destroy() {
      $container.remove();
    }
  };
}
