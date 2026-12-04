import { describe, it, expect, beforeEach } from 'vitest';
import TrackView from '../TrackView';
import { LABEL } from '../../../../../config/constants';

describe('TrackView', () => {
  let view;
  const state = { startTime: 0, durationTime: 1, label: 'Kick', gain: 1 };

  beforeEach(() => {
    document.body.innerHTML = '';
    view = new TrackView(document.body, { id: 'c1', groupId: 'r1' });
    view.render();
    view.update(state);
  });

  it('marks the clip selected and back', () => {
    view.select();
    expect(view.$root.classList.contains('is-selected')).toBe(true);

    view.deselect();
    expect(view.$root.classList.contains('is-selected')).toBe(false);
  });

  it('shades the clip from the top as its volume goes down, and not at full volume', () => {
    const $shade = view.$root.querySelector('.track-gain-indicator');
    expect($shade.hidden).toBe(true);

    view.patch({ gain: 0.25 }, { ...state, gain: 0.25 });
    expect($shade.hidden).toBe(false);
    expect($shade.style.height).toBe('75%');

    view.patch({ gain: 1 }, { ...state, gain: 1 });
    expect($shade.hidden).toBe(true);
  });

  it('says on its label that a muted clip plays nothing', () => {
    view.setMuted(true);

    expect(view.$label.dataset.tooltip).toBe(LABEL.CLIP_MUTED('Kick'));
  });
});
