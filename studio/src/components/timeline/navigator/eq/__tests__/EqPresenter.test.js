import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const views = vi.hoisted(() => []);

vi.mock('../createEqView', () => ({
  createEqView: (_parent, options) => {
    views.push(options);
    return { destroy: vi.fn() };
  }
}));

import EqPresenter from '../EqPresenter';
import { createEq } from '../../../../../project/eq';
import { eqResponse } from '../../../../../lib/audio/eq';
import { batch, signal } from '../../../../../lib/signal';

describe('EqPresenter', () => {
  let presenter;
  let view;
  let callbacks;
  let clipId;
  let clipEq;
  /** What the Inspector does when it shows a clip: the clip and its EQ, as signals */
  const show = (eq, id) =>
    batch(() => {
      clipId.set(id);
      clipEq.set(eq);
    });

  beforeEach(() => {
    views.length = 0;
    clipId = signal(null);
    clipEq = signal(null);
    callbacks = {
      onHear: vi.fn(),
      onChange: vi.fn(),
      onListen: vi.fn(),
      readSpectrum: vi.fn(() => null),
      onOpen: vi.fn()
    };
    presenter = new EqPresenter(document.createElement('div'), {
      clipId,
      eq: clipEq,
      changed: signal(true),
      playing: signal(false),
      opened: signal(null),
      ...callbacks
    });
    [view] = views;
  });

  afterEach(() => presenter.destroy());

  it('shows a clip without an EQ as a new, flat one, as if nothing were done', () => {
    expect(view.enabled.get()).toBe(false);

    show(null, 'clip-1');

    expect(view.enabled.get()).toBe(true);
    expect(view.eq.get()).toEqual(createEq());
    expect(view.edited.get()).toBe(false);
    expect(callbacks.onHear).not.toHaveBeenCalled();
  });

  it("passes on whether the EQ is the draft's, not the project's: its slot shows a dot", () => {
    expect(view.changed.get()).toBe(true);
  });

  it('gives the clip an EQ when a point is first moved, and Reset takes it away', () => {
    show(null, 'clip-1');

    view.onBandChange(1, { gain: 4 });
    view.onBandCommit();
    expect(callbacks.onChange.mock.lastCall[0].bands[1].gain).toBe(4);

    show(callbacks.onChange.mock.lastCall[0], 'clip-1');
    expect(view.edited.get()).toBe(true);

    view.onReset();
    expect(callbacks.onChange).toHaveBeenLastCalledWith(null);
  });

  it('lets a dragged band be heard at once, and hands it on when let go', () => {
    show(createEq(), 'clip-1');

    view.onBandChange(1, { frequency: 1234.6, gain: 30 });
    view.onBandChange(1, { frequency: 900.2, gain: -4.04 });

    // Within what the EQ can play: whole hertz, tenths of a decibel
    expect(view.eq.get().bands[1]).toMatchObject({ frequency: 900, gain: -4 });
    expect(callbacks.onHear).toHaveBeenLastCalledWith(view.eq.get());
    expect(callbacks.onChange).not.toHaveBeenCalled();

    view.onBandCommit();
    expect(callbacks.onChange).toHaveBeenCalledOnce();
    expect(callbacks.onChange.mock.calls[0][0].bands[1]).toMatchObject({
      frequency: 900,
      gain: -4
    });
  });

  it('puts a dragged point where the pointer is on the curve, with what the other bands add', () => {
    const eq = createEq();
    eq.bands[2] = { ...eq.bands[2], frequency: 500, gain: 6 };
    show(eq, 'clip-1');

    // The bell at 400 Hz to a curve level of +9 dB at 450 Hz, beside the +6 dB bell at 500 Hz
    view.onBandMove(1, { frequency: 450, level: 9 });

    const moved = view.eq.get();
    expect(moved.bands[1].frequency).toBe(450);
    expect(moved.bands[1].gain).toBeLessThan(9);
    expect(eqResponse(moved, [450])[0]).toBeCloseTo(9, 0);
  });

  it('moves a band turned off in frequency only: its gain has no say in the curve', () => {
    const eq = createEq();
    eq.bands[1] = { ...eq.bands[1], gain: 4, on: false };
    show(eq, 'clip-1');

    view.onBandMove(1, { frequency: 600, level: 9 });

    expect(view.eq.get().bands[1]).toMatchObject({ frequency: 600, gain: 4 });
  });

  it('gives a shelf twice the level asked at its corner, where it adds half its gain', () => {
    show(createEq(), 'clip-1');

    view.onBandMove(0, { frequency: 100, level: 3 });

    expect(view.eq.get().bands[0].gain).toBeCloseTo(6, 0);
  });

  it('keeps a drag going while the clip and its EQ stay as they are', () => {
    const eq = createEq();
    show(eq, 'clip-1');
    view.onSelect(1);
    view.onBandChange(1, { gain: 6 });

    // The Inspector redraws (a toast, a render): the same clip, the same EQ
    show(eq, 'clip-1');
    expect(view.eq.get().bands[1].gain).toBe(6);

    view.onBandCommit();
    expect(callbacks.onChange.mock.lastCall[0].bands[1].gain).toBe(6);
  });

  it('drops a drag when the EQ really changes, or another clip is shown', () => {
    show(createEq(), 'clip-1');
    view.onSelect(1);
    view.onBandChange(1, { gain: 6 });

    // Undo mid-drag: the clip's EQ is another
    show({ ...createEq(), on: false }, 'clip-1');
    expect(view.eq.get().bands[1].gain).toBe(0);
    view.onBandCommit();
    expect(callbacks.onChange).not.toHaveBeenCalled();

    view.onBandChange(1, { gain: 3 });
    show(null, 'clip-2');
    expect(view.eq.get()).toEqual(createEq());
    expect(view.selected.get()).toBeNull();
    expect(callbacks.onListen).toHaveBeenLastCalledWith(null);
    view.onBandCommit();
    expect(callbacks.onChange).not.toHaveBeenCalled();
  });

  it('adds a band where asked, in frequency order, and selects it; removes it again', () => {
    show(createEq(), 'clip-1');

    view.onAddBand(1000.4, 3.04);
    const added = callbacks.onChange.mock.lastCall[0];
    expect(added.bands.map(band => band.frequency)).toEqual([100, 400, 1000, 2500, 8000]);
    expect(added.bands[2]).toMatchObject({ type: 'peaking', gain: 3, on: true });
    expect(view.selected.get()).toBe(2);

    show(added, 'clip-1');
    view.onRemoveBand(2);
    expect(callbacks.onChange.mock.lastCall[0]).toEqual(createEq());
    expect(view.selected.get()).toBeNull();
  });

  it('adds no band past eight, and never removes the last one', () => {
    const full = { on: true, bands: Array.from({ length: 8 }, () => createEq().bands[1]) };
    show(full, 'clip-1');
    view.onAddBand(1000, 0);

    const one = { on: true, bands: [createEq().bands[1]] };
    show(one, 'clip-1');
    view.onRemoveBand(0);

    expect(callbacks.onChange).not.toHaveBeenCalled();
  });

  it('makes a band a cut without a resonance peak', () => {
    show(createEq(), 'clip-1');

    view.onBandType(0, 'highpass');

    expect(callbacks.onChange.mock.lastCall[0].bands[0]).toMatchObject({
      type: 'highpass',
      q: 0.71
    });
  });

  it('plays a band alone while it is listened to', () => {
    show(createEq(), 'clip-1');

    view.onListen(2);
    expect(callbacks.onListen).toHaveBeenLastCalledWith(createEq().bands[2]);

    view.onListen(null);
    expect(callbacks.onListen).toHaveBeenLastCalledWith(null);
  });

  it('bypasses and turns a band off', () => {
    show(createEq(), 'clip-1');

    view.onBypass();
    expect(callbacks.onChange).toHaveBeenLastCalledWith({ ...createEq(), on: false });

    view.onBandToggle(0);
    expect(callbacks.onChange.mock.lastCall[0].bands[0].on).toBe(false);
  });

  it('reads the spectrum of what plays', () => {
    view.spectrum.read([100]);

    expect(callbacks.readSpectrum).toHaveBeenCalledWith([100]);
  });
});
