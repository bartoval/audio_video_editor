import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('../../Mediator', () => ({ default: { registerPlayer: vi.fn() } }));
vi.mock('../../../services/EventService', () => ({
  on: vi.fn(() => vi.fn()),
  emitLocal: vi.fn()
}));
vi.mock('../../../store', async () => ({
  playbackStore: {
    subscribe: vi.fn(() => vi.fn()),
    getState: vi.fn(() => ({ isPlaying: false, time: 0, isLoopEnabled: false }))
  },
  uiStore: (await vi.importActual('../../../store/uiStore')).default
}));

import PlayerPresenter from '../PlayerPresenter';
import { uiStore } from '../../../store';

describe('PlayerPresenter', () => {
  let player;

  beforeEach(() => {
    document.body.innerHTML = '<div class="studio-preview"></div>';
    player = new PlayerPresenter(document.querySelector('.studio-preview'));
  });

  afterEach(() => {
    player.destroy?.();
    document.body.innerHTML = '';
  });

  const timerText = () => document.querySelector('[data-ref="time"]').textContent;

  it('shows the initial time right away instead of the --:--.-- placeholder', () => {
    expect(timerText()).toBe('00:00.00');
  });

  it('updates the timer when the time changes', () => {
    player.setState({ currentTime: 65.5 });

    expect(timerText()).toBe('01:05.50');
  });

  it('is a compact bar under what it plays, a window of its own, with its progress bar and controls', () => {
    player.destroy?.();
    document.body.innerHTML = '<div class="studio-transport"></div>';
    player = new PlayerPresenter(document.querySelector('.studio-transport'));

    expect(
      document.querySelector('.studio-transport > .player-panel.surface--window')
    ).not.toBeNull();
    // Where it plays, and a place to drag it to: the timeline may be zoomed elsewhere
    expect(document.querySelector('.transport-scrubber')).not.toBeNull();
    expect(document.querySelector('.button--play')).not.toBeNull();

    // Times and lengths reach the timer
    player.setState({ currentTime: 3, duration: 10 });
    expect(timerText()).toBe('00:03.00');
  });

  it("opens and closes the Mixer's drawer, and shows it open whoever opened it", () => {
    const $mixer = document.querySelector('[aria-controls="mixer"]');

    $mixer.click();
    expect(uiStore.getState().mixerOpen).toBe(true);
    expect($mixer.getAttribute('aria-pressed')).toBe('true');

    // Closed from the drawer itself
    uiStore.actions.setMixerOpen(false);
    expect($mixer.getAttribute('aria-pressed')).toBe('false');
  });
});
