import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createEqView } from '../createEqView';
import { signal } from '../../../../../lib/signal';
import { createEq } from '../../../../../project/eq';
import { LABEL } from '../../../../../config/constants';

/** The graph: 300 px wide, 20 Hz to 20 kHz between 10 px margins, -24 to +24 dB over 150 px */
const WIDTH = 300;

describe('createEqView', () => {
  let parent;
  let eq;
  let selected;
  let edited;
  let changed;
  let enabled;
  let playing;
  let open;
  let levels;
  let callbacks;
  let view;
  const points = () => [...parent.querySelectorAll('.eq__point')];
  const ref = name => parent.querySelector(`[data-ref="${name}"]`);
  const pointer = (type, target, init = {}) =>
    target.dispatchEvent(
      new PointerEvent(type, { pointerId: 1, button: 0, bubbles: true, ...init })
    );

  beforeEach(() => {
    // happy-dom gives SVG elements no layout
    Object.defineProperty(SVGElement.prototype, 'clientWidth', {
      get: () => WIDTH,
      configurable: true
    });
    vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: 0,
      top: 0,
      width: WIDTH,
      height: 150
    });
    parent = document.createElement('div');
    document.body.append(parent);
    eq = signal(createEq());
    selected = signal(null);
    edited = signal(false);
    changed = signal(false);
    enabled = signal(true);
    playing = signal(false);
    open = signal(false);
    levels = null;
    callbacks = {
      onSelect: vi.fn(index => selected.set(index)),
      onBandMove: vi.fn(),
      onBandChange: vi.fn(),
      onBandCommit: vi.fn(),
      onBandToggle: vi.fn(),
      onBandType: vi.fn(),
      onAddBand: vi.fn(),
      onRemoveBand: vi.fn(),
      onListen: vi.fn(),
      onBypass: vi.fn(),
      onReset: vi.fn(),
      onToggle: vi.fn(() => open.set(!open.peek()))
    };
    view = createEqView(parent, {
      open,
      eq,
      selected,
      edited,
      changed,
      enabled,
      playing,
      spectrum: { read: () => levels },
      ...callbacks
    });
  });

  afterEach(() => {
    view.destroy();
    parent.remove();
    vi.restoreAllMocks();
    delete SVGElement.prototype.clientWidth;
  });

  it('shows a point per band, where its frequency and gain are', () => {
    expect(points()).toHaveLength(4);
    const bell = points()[1];
    expect(Number(bell.getAttribute('cx'))).toBeCloseTo(
      10 + (Math.log10(400 / 20) / 3) * (WIDTH - 20),
      3
    );
    expect(bell.getAttribute('cy')).toBe('75');
    expect(bell.getAttribute('aria-label')).toBe(`${LABEL.EQ_TYPES.peaking}: 400 Hz, 0 dB`);
  });

  it('can be reset only once the clip has an EQ, and stays in place, disabled, without a clip', () => {
    expect(ref('reset').disabled).toBe(true);
    edited.set(true);
    expect(ref('reset').disabled).toBe(false);

    ref('reset').click();
    expect(callbacks.onReset).toHaveBeenCalled();

    enabled.set(false);
    expect(view.el.hidden).toBe(false);
    expect(view.el.classList.contains('is-disabled')).toBe(true);
    expect(ref('on').disabled).toBe(true);
    expect(ref('reset').disabled).toBe(true);
  });

  it('selects a pressed band, and moves it by as much as the pointer once it really moves', () => {
    const bell = points()[1];
    const cx = Number(bell.getAttribute('cx'));
    // Grabbed 4 px right of its centre: the band keeps that offset, no jump
    pointer('pointerdown', bell, { clientX: cx + 4, clientY: 75 });
    pointer('pointermove', window, { clientX: cx + 5, clientY: 76 });
    expect(callbacks.onSelect).toHaveBeenCalledWith(1);
    expect(callbacks.onBandMove).not.toHaveBeenCalled();

    // To the middle of the axis, a quarter from the top: 20 Hz × 1000^0.5, +12 dB
    pointer('pointermove', window, { clientX: 150 + 4, clientY: 75 - (75 - 8) / 2 });
    pointer('pointerup', window, { clientX: 154, clientY: 40 });

    const [index, to] = callbacks.onBandMove.mock.calls[0];
    expect(index).toBe(1);
    expect(to.frequency).toBeCloseTo(20 * Math.sqrt(1000), 3);
    expect(to.level).toBeCloseTo(12, 6);
    expect(callbacks.onBandCommit).toHaveBeenCalledOnce();
    expect(points()[1].classList.contains('is-selected')).toBe(true);
  });

  it('only selects a band on a click that does not move it', () => {
    pointer('pointerdown', points()[1], { clientX: 100, clientY: 75 });
    pointer('pointerup', window, { clientX: 101, clientY: 75 });

    expect(callbacks.onSelect).toHaveBeenCalledWith(1);
    expect(callbacks.onBandMove).not.toHaveBeenCalled();
    expect(callbacks.onBandCommit).not.toHaveBeenCalled();
  });

  it('draws each point on the curve, where the other bands lift it too', () => {
    const lifted = createEq();
    lifted.bands[1] = { ...lifted.bands[1], gain: 12 };
    lifted.bands[2] = { ...lifted.bands[2], frequency: 500 };
    eq.set(lifted);

    // The flat bell at 500 Hz sits on the slope of the +12 dB bell at 400 Hz
    expect(Number(points()[2].getAttribute('cy'))).toBeLessThan(75);
  });

  it('moves a cut only in frequency', () => {
    eq.set({ on: true, bands: [{ type: 'highpass', frequency: 80, gain: 0, q: 0.71, on: true }] });
    pointer('pointerdown', points()[0], { clientX: 0, clientY: 0 });
    pointer('pointermove', window, { clientX: 50, clientY: 10 });

    expect(callbacks.onBandMove.mock.calls[0][1]).not.toHaveProperty('level');
  });

  it("shows the selected band's values, and reports what is typed in them", () => {
    // No band selected: the fields are there, empty and disabled
    expect(ref('frequency').disabled).toBe(true);
    expect(ref('frequency').value).toBe('');
    expect(ref('listen').disabled).toBe(true);

    selected.set(1);
    expect(ref('frequency').disabled).toBe(false);
    expect(ref('type').value).toBe('peaking');
    expect(ref('frequency').value).toBe('400');
    expect(ref('q').disabled).toBe(false);

    ref('frequency').value = '520';
    ref('frequency').dispatchEvent(new Event('input'));
    ref('frequency').dispatchEvent(new Event('change'));
    expect(callbacks.onBandChange).toHaveBeenCalledWith(1, { frequency: 520 });
    expect(callbacks.onBandCommit).toHaveBeenCalled();

    ref('type').value = 'notch';
    ref('type').dispatchEvent(new Event('change'));
    expect(callbacks.onBandType).toHaveBeenCalledWith(1, 'notch');

    // A shelf has no width
    selected.set(0);
    expect(ref('q').disabled).toBe(true);
    expect(ref('slope').disabled).toBe(true);
  });

  it("offers a cut's slope, and reports a new one as a finished change", () => {
    eq.set({
      on: true,
      bands: [{ type: 'highpass', frequency: 80, gain: 0, q: 0.71, on: true, slope: 24 }]
    });
    selected.set(0);
    expect(ref('slope').disabled).toBe(false);
    expect(ref('slope').value).toBe('24');

    ref('slope').value = '48';
    ref('slope').dispatchEvent(new Event('change'));
    expect(callbacks.onBandChange).toHaveBeenCalledWith(0, { slope: 48 });
    expect(callbacks.onBandCommit).toHaveBeenCalled();
  });

  it('adds a band on a double click of the curve, and removes the selected one', () => {
    ref('graph').dispatchEvent(
      new MouseEvent('dblclick', { clientX: 150, clientY: 75, bubbles: true })
    );
    const [frequency, gain] = callbacks.onAddBand.mock.calls[0];
    expect(frequency).toBeCloseTo(20 * Math.sqrt(1000), 3);
    expect(gain).toBeCloseTo(0, 6);

    selected.set(2);
    ref('removeBand').click();
    expect(callbacks.onRemoveBand).toHaveBeenCalledWith(2);

    points()[3].dispatchEvent(new KeyboardEvent('keydown', { key: 'Delete', bubbles: true }));
    expect(callbacks.onRemoveBand).toHaveBeenLastCalledWith(3);
  });

  it('plays a band alone while Listen is held, or while a point is Alt-pressed', () => {
    selected.set(1);
    pointer('pointerdown', ref('listen'));
    expect(callbacks.onListen).toHaveBeenLastCalledWith(1);
    pointer('pointerup', window);
    expect(callbacks.onListen).toHaveBeenLastCalledWith(null);

    pointer('pointerdown', points()[2], { altKey: true });
    expect(callbacks.onListen).toHaveBeenLastCalledWith(2);
    expect(callbacks.onBandMove).not.toHaveBeenCalled();
    pointer('pointerup', window);
    expect(callbacks.onListen).toHaveBeenLastCalledWith(null);
  });

  it('moves the focused band with the arrows, and keeps it when the key is let go', () => {
    const bell = points()[1];
    bell.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
    bell.dispatchEvent(new KeyboardEvent('keyup', { key: 'ArrowUp', bubbles: true }));

    expect(callbacks.onBandChange).toHaveBeenCalledWith(1, { gain: 0.5 });
    expect(callbacks.onBandCommit).toHaveBeenCalled();
  });

  it('does nothing on a double click of a point: it neither turns the band off nor adds one', () => {
    points()[1].dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));

    expect(callbacks.onBandToggle).not.toHaveBeenCalled();
    expect(callbacks.onAddBand).not.toHaveBeenCalled();
  });

  it('keeps the point of a band turned off on the curve, and moves it in frequency only', () => {
    const lifted = createEq();
    lifted.bands[1] = { ...lifted.bands[1], gain: 12 };
    lifted.bands[2] = { ...lifted.bands[2], frequency: 500, gain: -12, on: false };
    eq.set(lifted);

    // The bell turned off sits on the slope of the +12 dB bell, not at its own -12 dB
    const $off = points()[2];
    expect(Number($off.getAttribute('cy'))).toBeLessThan(75);
    expect($off.classList.contains('is-off')).toBe(true);

    pointer('pointerdown', $off, { clientX: 0, clientY: 0 });
    pointer('pointermove', window, { clientX: 20, clientY: 30 });
    expect(callbacks.onBandMove.mock.calls[0][1]).not.toHaveProperty('level');
  });

  it('turns a band on or off with its switch, and shows the bypass', () => {
    selected.set(0);
    ref('bandOn').click();
    expect(callbacks.onBandToggle).toHaveBeenCalledWith(0);

    ref('on').click();
    expect(callbacks.onBypass).toHaveBeenCalled();
    eq.set({ ...createEq(), on: false });
    expect(ref('on').checked).toBe(false);
    expect(ref('summary').textContent).toBe(LABEL.EQ_SUMMARY_OFF);
    expect(ref('graph').classList.contains('is-bypassed')).toBe(true);
  });

  it('is a slot that opens and closes, with what it does and a dot when changed', () => {
    // Closed at first: what it does is in its head
    expect(ref('toggle').getAttribute('aria-expanded')).toBe('false');
    expect(ref('body').hidden).toBe(true);
    expect(ref('summary').textContent).toBe(LABEL.EQ_SUMMARY_FLAT);
    expect(ref('changed').hidden).toBe(true);

    const bands = createEq().bands.map((band, index) =>
      index === 1 ? { ...band, gain: 3 } : band
    );
    eq.set({ on: true, bands });
    changed.set(true);
    expect(ref('summary').textContent).toBe(LABEL.EQ_SUMMARY_BANDS(1));
    expect(ref('changed').hidden).toBe(false);

    ref('toggle').click();
    expect(ref('toggle').getAttribute('aria-expanded')).toBe('true');
    expect(ref('body').hidden).toBe(false);

    ref('toggle').click();
    expect(ref('body').hidden).toBe(true);
    // Closed, it still says what it does
    expect(ref('summary').textContent).toBe(LABEL.EQ_SUMMARY_BANDS(1));
  });

  it('draws what plays under the curve only while something plays', async () => {
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
    const $spectrum = parent.querySelector('.eq__spectrum');
    levels = Array(160).fill(-60);
    await frame();
    expect($spectrum.hasAttribute('d')).toBe(false);

    playing.set(true);
    await frame();
    await frame();
    // -60 dB is half way up from -100 to -20
    expect($spectrum.getAttribute('d')).toContain(',75.0');

    playing.set(false);
    expect($spectrum.hasAttribute('d')).toBe(false);
  });
});
