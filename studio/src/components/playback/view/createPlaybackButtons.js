/** Playback buttons factory - play/pause/stop/skip controls */
import { createElement, createIconButton } from '../../../lib';
import { setIcon } from '../../../ui';
import { ELEMENT_ID, PLAYBACK } from '../../../config/ui';
import { LABEL } from '../../../config/constants';

const { SKIP_SECONDS } = PLAYBACK;

export function createPlaybackButtons($parent) {
  let handlers = {};
  let isPlaying = false;
  let isLoopActive = false;
  let hasMarkers = false;
  let canLoop = false;
  let mixerOpen = false;

  const $container = createElement('div', {
    className: 'transport-buttons',
    parent: $parent
  });

  const $el = createElement('div', {
    className: 'transport-group',
    attributes: { role: 'group', 'aria-label': LABEL.PLAYBACK_CONTROLS },
    parent: $container
  });

  const handleClick = callback => event => {
    event.preventDefault();
    event.stopPropagation();
    callback();
  };

  createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'skip-start-fill',
    tooltip: LABEL.REWIND,
    attrs: { 'aria-label': LABEL.REWIND },
    onClick: handleClick(() => handlers.onRewind?.()),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'skip-backward-fill',
    tooltip: LABEL.SKIP_BACK(SKIP_SECONDS),
    attrs: { 'aria-label': LABEL.SKIP_BACK(SKIP_SECONDS) },
    onClick: handleClick(() => handlers.onSkipBack?.(SKIP_SECONDS)),
    parent: $el
  });

  // One button plays and pauses, so the press lands on the button that stays (ui button--play)
  const $playBtn = createIconButton({
    variant: 'primary',
    size: 'lg',
    icon: 'play-fill',
    iconSize: 'lg',
    tooltip: LABEL.PLAY_TIMELINE,
    attrs: { 'aria-label': LABEL.PLAY },
    onClick: handleClick(() => (isPlaying ? handlers.onPause?.() : handlers.onPlay?.())),
    parent: $el
  });
  $playBtn.classList.add('button--play');

  createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'stop-fill',
    tooltip: LABEL.STOP,
    attrs: { 'aria-label': LABEL.STOP },
    onClick: handleClick(() => handlers.onStop?.()),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'skip-forward-fill',
    tooltip: LABEL.SKIP_FORWARD(SKIP_SECONDS),
    attrs: { 'aria-label': LABEL.SKIP_FORWARD(SKIP_SECONDS) },
    onClick: handleClick(() => handlers.onSkipForward?.(SKIP_SECONDS)),
    parent: $el
  });

  createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'skip-end-fill',
    tooltip: LABEL.GO_TO_END,
    attrs: { 'aria-label': LABEL.GO_TO_END },
    onClick: handleClick(() => handlers.onFastForward?.()),
    parent: $el
  });

  const $markerGroup = createElement('div', {
    className: 'transport-group transport-group--markers',
    attributes: { role: 'group', 'aria-label': LABEL.MARKER_NAVIGATION },
    parent: $container
  });

  const $prevMarkerBtn = createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'chevron-bar-left',
    tooltip: LABEL.PREVIOUS_MARKER_HINT,
    attrs: { 'aria-label': LABEL.PREVIOUS_MARKER, disabled: true },
    onClick: handleClick(() => handlers.onMarkerPrevious?.()),
    parent: $markerGroup
  });

  const $nextMarkerBtn = createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'chevron-bar-right',
    tooltip: LABEL.NEXT_MARKER_HINT,
    attrs: { 'aria-label': LABEL.NEXT_MARKER, disabled: true },
    onClick: handleClick(() => handlers.onMarkerNext?.()),
    parent: $markerGroup
  });

  const $loopBtn = createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'repeat',
    tooltip: LABEL.LOOP_MARKERS_NEEDS_TWO,
    attrs: { 'aria-label': LABEL.LOOP_MARKERS, disabled: true },
    onClick: handleClick(() => handlers.onLoopToggle?.()),
    parent: $markerGroup
  });

  // The Mixer's drawer opens under the timeline (ADR 018 §3)
  const $mixerGroup = createElement('div', {
    className: 'transport-group transport-group--mixer',
    attributes: { role: 'group', 'aria-label': LABEL.MIXER },
    parent: $container
  });

  const $mixerBtn = createIconButton({
    variant: 'ghost',
    size: 'md',
    iconSize: 'md',
    icon: 'sliders2-vertical',
    tooltip: LABEL.MIXER_HINT,
    attrs: {
      'aria-label': LABEL.MIXER,
      'aria-pressed': 'false',
      'aria-controls': ELEMENT_ID.MIXER
    },
    onClick: handleClick(() => handlers.onMixerToggle?.()),
    parent: $mixerGroup
  });

  const updateMarkerButtons = () => {
    $prevMarkerBtn.disabled = !hasMarkers;
    $nextMarkerBtn.disabled = !hasMarkers;
    // The loop is between the first two markers: with fewer, it says what to add
    $loopBtn.disabled = !canLoop;
    $loopBtn.dataset.tooltip = canLoop ? LABEL.LOOP_MARKERS_HINT : LABEL.LOOP_MARKERS_NEEDS_TWO;
    $loopBtn.classList.toggle('active', isLoopActive);
  };

  const updateButtons = () => {
    setIcon($playBtn.querySelector('.icon'), isPlaying ? 'pause-fill' : 'play-fill');
    $playBtn.setAttribute('aria-label', isPlaying ? LABEL.PAUSE : LABEL.PLAY);
    // The tooltip names the key too: Space plays and pauses wherever no control has the focus
    $playBtn.setAttribute('data-tooltip', isPlaying ? LABEL.PAUSE_TIMELINE : LABEL.PLAY_TIMELINE);
    $playBtn.classList.toggle('is-active', isPlaying);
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

      if (state.canLoop !== undefined) {
        canLoop = state.canLoop;
        updateMarkerButtons();
      }

      if (state.isLoopActive !== undefined) {
        isLoopActive = state.isLoopActive;
        updateMarkerButtons();
      }

      if (state.mixerOpen !== undefined && state.mixerOpen !== mixerOpen) {
        mixerOpen = state.mixerOpen;
        $mixerBtn.classList.toggle('active', mixerOpen);
        $mixerBtn.setAttribute('aria-pressed', String(mixerOpen));
      }
    },

    destroy() {
      $container.remove();
    }
  };
}
