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

  it('names its two groups of controls', () => {
    const groups = [...document.querySelectorAll('[role="group"]')];
    expect(groups.map($group => $group.getAttribute('aria-label'))).toEqual([
      LABEL.PLAYBACK_CONTROLS,
      LABEL.MARKER_NAVIGATION
    ]);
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

  it('shows what a press will do, and stays lit while playing', () => {
    expect($play().getAttribute('aria-label')).toBe(LABEL.PLAY);
    expect($play().classList.contains('is-active')).toBe(false);

    buttons.setState({ isPlaying: true });
    expect($play().getAttribute('aria-label')).toBe(LABEL.PAUSE);
    expect($play().getAttribute('data-tooltip')).toBe(LABEL.PAUSE);
    expect($play().querySelector('.icon').classList.contains('icon-pause-fill')).toBe(true);
    expect($play().classList.contains('is-active')).toBe(true);

    buttons.setState({ isPlaying: false });
    expect($play().querySelector('.icon').classList.contains('icon-play-fill')).toBe(true);
    expect($play().classList.contains('is-active')).toBe(false);
  });
});
