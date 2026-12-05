import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

import RulerController from '../RulerController';
import RulerView from '../RulerView';
import scaleManager from '../../../../../services/ScaleManager';
import { playbackStore } from '../../../../../store';

const pointer = (type, target, clientX) =>
  target.dispatchEvent(
    new PointerEvent(type, { pointerId: 1, button: 0, clientX, clientY: 5, bubbles: true })
  );

describe('RulerController', () => {
  let $timeline;
  let $navigator;
  let ruler;
  let callbacks;

  beforeEach(() => {
    $timeline = document.createElement('div');
    $timeline.className = 'timeline';
    $navigator = document.createElement('div');
    $navigator.className = 'navigator';
    $timeline.appendChild($navigator);
    document.body.appendChild($timeline);
    callbacks = { lineArea: $timeline, onMove: vi.fn(), onStart: vi.fn(), onStop: vi.fn() };
    ruler = new RulerController($navigator, callbacks);
    ruler.init(100);
  });

  afterEach(() => {
    ruler?.destroy();
    $timeline.remove();
    playbackStore.setState({ isPlaying: false });
  });

  const drag = () => {
    const $handle = $timeline.querySelector('[data-testid="scrubber-handle"]');
    pointer('pointerdown', $handle, 10);
    pointer('pointermove', window, 200);
    pointer('pointerup', window, 200);
  };

  it('stays paused after a drag, even if playback ran and was paused before', () => {
    // The playback loop moved the scrubber, then a pause outside the timeline stopped it
    playbackStore.setState({ isPlaying: true });
    playbackStore.setState({ isPlaying: false });

    drag();

    expect(callbacks.onStop).toHaveBeenCalled();
    expect(callbacks.onMove).toHaveBeenCalled();
    expect(callbacks.onStart).not.toHaveBeenCalled();
  });

  it('resumes playback after a drag that started while playing', () => {
    playbackStore.setState({ isPlaying: true });

    drag();

    expect(callbacks.onStart).toHaveBeenCalledOnce();
  });

  it('brings a playhead out of sight into the view when it is moved there (a seek)', () => {
    // A 400 px view, zoomed in so the timeline is far wider than it
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
    ruler.zoomContinuous(scaleManager.getLimits().min);
    const onScreen = () => ruler.getAbsolutePosX() - ruler.getPosX();

    // The view moved away to the end: the playhead, at 0 s, is out of sight on the left
    ruler.scrollTo(ruler.getMaxWidth() - 400);
    expect(onScreen()).toBeLessThan(0);

    ruler.moveTo(ruler.getMaxWidth() / 2);
    expect(onScreen()).toBeGreaterThanOrEqual(0);
    expect(onScreen()).toBeLessThanOrEqual(400);
    vi.restoreAllMocks();
  });

  it("tells the playhead's place in the view: where it is, or the middle when out of sight", () => {
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400);
    ruler.zoomContinuous(scaleManager.getLimits().min);

    ruler.moveTo(100);
    expect(ruler.getPlayheadPlace()).toBeCloseTo(ruler.getAbsolutePosX() - ruler.getPosX(), 6);

    // At the view's left edge, even a hair before it by rounding: in sight, where it is
    ruler.scrollTo(ruler.getAbsolutePosX() + 1e-12);
    expect(ruler.getPlayheadPlace()).toBeCloseTo(0, 6);

    ruler.scrollTo(ruler.getMaxWidth() - 400);
    expect(ruler.getPlayheadPlace()).toBe(200);
    vi.restoreAllMocks();
  });

  it('sets the timeline zoom, and keeps a zoom within its limits', () => {
    expect(scaleManager.isInitialized()).toBe(true);
    const { min } = scaleManager.getLimits();

    ruler.zoomContinuous(min / 10);

    expect(scaleManager.getScale()).toBe(min);
  });

  it('keeps the zoom when another ruler (the minimap) goes away', () => {
    const minimap = new RulerView(document.createElement('div'));
    minimap.initMinimap(100);
    minimap.destroy();

    expect(scaleManager.isInitialized()).toBe(true);

    ruler.destroy();
    ruler = null;
    expect(scaleManager.isInitialized()).toBe(false);
  });
});
