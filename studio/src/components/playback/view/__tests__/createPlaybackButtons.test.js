import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createPlaybackButtons } from '../createPlaybackButtons';
import { LABEL } from '../../../../config/constants';

describe('createPlaybackButtons', () => {
  let buttons;
  let handlers;
  const $play = () => document.querySelector('.button--play');

  beforeEach(() => {
    handlers = { onPlay: vi.fn(), onPause: vi.fn() };
    buttons = createPlaybackButtons(document.body);
    buttons.bind(handlers);
  });

  afterEach(() => {
    buttons.destroy();
    document.body.innerHTML = '';
  });

  it('names its groups of controls', () => {
    const groups = [...document.querySelectorAll('[role="group"]')];
    expect(groups.map($group => $group.getAttribute('aria-label'))).toEqual([
      LABEL.PLAYBACK_CONTROLS,
      LABEL.MARKER_NAVIGATION,
      LABEL.MIXER
    ]);
  });

  it('opens and closes the Mixer, lit while it is open', () => {
    handlers.onMixerToggle = vi.fn();
    const $mixer = document.querySelector('[aria-controls="mixer"]');
    expect($mixer.getAttribute('aria-pressed')).toBe('false');

    $mixer.click();
    expect(handlers.onMixerToggle).toHaveBeenCalledTimes(1);

    buttons.setState({ mixerOpen: true });
    expect($mixer.getAttribute('aria-pressed')).toBe('true');
    expect($mixer.classList.contains('active')).toBe(true);
  });

  it('plays and pauses with one button, the design system play', () => {
    expect(document.querySelectorAll('.button--play')).toHaveLength(1);

    $play().click();
    expect(handlers.onPlay).toHaveBeenCalledTimes(1);

    buttons.setState({ isPlaying: true });
    $play().click();
    expect(handlers.onPause).toHaveBeenCalledTimes(1);
    expect(handlers.onPlay).toHaveBeenCalledTimes(1);
  });

  it('loops between the first two markers, and says to add two until there are', () => {
    const $loop = () => document.querySelector(`[aria-label="${LABEL.LOOP_MARKERS}"]`);
    buttons.setState({ hasMarkers: true, canLoop: false });
    expect($loop().disabled).toBe(true);
    expect($loop().dataset.tooltip).toBe(LABEL.LOOP_MARKERS_NEEDS_TWO);

    buttons.setState({ canLoop: true });
    expect($loop().disabled).toBe(false);
    expect($loop().dataset.tooltip).toBe(LABEL.LOOP_MARKERS_HINT);
  });

  it('shows what a press will do, and stays lit while playing', () => {
    expect($play().getAttribute('aria-label')).toBe(LABEL.PLAY);
    expect($play().classList.contains('is-active')).toBe(false);

    buttons.setState({ isPlaying: true });
    expect($play().getAttribute('aria-label')).toBe(LABEL.PAUSE);
    // The tooltip names the key as well
    expect($play().getAttribute('data-tooltip')).toBe(LABEL.PAUSE_TIMELINE);
    expect($play().querySelector('.icon').classList.contains('icon-pause-fill')).toBe(true);
    expect($play().classList.contains('is-active')).toBe(true);

    buttons.setState({ isPlaying: false });
    expect($play().querySelector('.icon').classList.contains('icon-play-fill')).toBe(true);
    expect($play().classList.contains('is-active')).toBe(false);
  });
});
