/** Playback buttons factory - play/pause/stop/skip controls */
import { createElement, createIconButton, togglePair } from '../../../lib';
import { CSS_CLASS, PLAYBACK } from '../../../config/ui';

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
    attrs: { role: 'group', 'aria-label': 'Playback controls' },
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
    tooltip: 'Rewind to start',
    attrs: { 'aria-label': 'Rewind to start' },
    onClick: handleClick(() => handlers.onRewind?.()),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    icon: 'skip-backward-fill',
    tooltip: `Skip back ${SKIP_SECONDS}s`,
    attrs: { 'aria-label': `Skip back ${SKIP_SECONDS} seconds` },
    onClick: handleClick(() => handlers.onSkipBack?.(SKIP_SECONDS)),
    parent: $el
  });

  const $playBtn = createIconButton({
    variant: 'primary',
    size: 'lg',
    icon: 'play-fill',
    tooltip: 'Play',
    attrs: { 'aria-label': 'Play' },
    onClick: handleClick(() => handlers.onPlay?.()),
    parent: $el
  });

  const $pauseBtn = createIconButton({
    variant: 'primary',
    size: 'lg',
    icon: 'pause-fill',
    tooltip: 'Pause',
    attrs: { 'aria-label': 'Pause' },
    onClick: handleClick(() => handlers.onPause?.()),
    parent: $el
  });
  $pauseBtn.classList.add(CSS_CLASS.HIDE);
  $playBtn.classList.add('transport-play');
  $pauseBtn.classList.add('transport-play');

  createIconButton({
    variant: 'ghost',
    icon: 'stop-fill',
    tooltip: 'Stop',
    attrs: { 'aria-label': 'Stop' },
    onClick: handleClick(() => handlers.onStop?.()),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    icon: 'skip-forward-fill',
    tooltip: `Skip forward ${SKIP_SECONDS}s`,
    attrs: { 'aria-label': `Skip forward ${SKIP_SECONDS} seconds` },
    onClick: handleClick(() => handlers.onSkipForward?.(SKIP_SECONDS)),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    icon: 'skip-end-fill',
    tooltip: 'Go to end',
    attrs: { 'aria-label': 'Go to end' },
    onClick: handleClick(() => handlers.onFastForward?.()),
    parent: $el
  });

  const $markerGroup = createElement('div', {
    className: 'transport-group transport-group--markers',
    attrs: { role: 'group', 'aria-label': 'Marker navigation' },
    parent: $container
  });

  const $prevMarkerBtn = createIconButton({
    variant: 'ghost',
    icon: 'chevron-bar-left',
    tooltip: 'Previous marker ([)',
    attrs: { 'aria-label': 'Previous marker', disabled: true },
    onClick: handleClick(() => handlers.onMarkerPrevious?.()),
    parent: $markerGroup
  });

  const $nextMarkerBtn = createIconButton({
    variant: 'ghost',
    icon: 'chevron-bar-right',
    tooltip: 'Next marker (])',
    attrs: { 'aria-label': 'Next marker', disabled: true },
    onClick: handleClick(() => handlers.onMarkerNext?.()),
    parent: $markerGroup
  });

  const $loopBtn = createIconButton({
    variant: 'ghost',
    icon: 'repeat',
    tooltip: 'Loop between markers (L)',
    attrs: { 'aria-label': 'Loop between markers', disabled: true },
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
