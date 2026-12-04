import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createWaveform } from '../Waveform';

/** 2D context that records each stroke: its color and the y of every point */
const fakeContext = strokes => {
  let points = [];

  return {
    strokeStyle: '',
    lineWidth: 1,
    setTransform() {},
    clearRect() {},
    save() {},
    restore() {},
    rect() {},
    clip() {},
    beginPath() {
      points = [];
    },
    moveTo() {},
    lineTo(_, y) {
      points.push(y);
    },
    stroke() {
      strokes.push({ color: this.strokeStyle, points });
    }
  };
};

const sizeOf = ($el, width, height = 40) => {
  Object.defineProperty($el, 'clientWidth', { value: width, configurable: true });
  Object.defineProperty($el, 'clientHeight', { value: height, configurable: true });
};

/** Source of `duration` seconds whose columns all hold `level` */
const levelSource = (level, duration = 10) => ({
  duration,
  read: vi.fn(({ columns }) => new Float32Array(columns * 2).fill(level))
});

describe('createWaveform', () => {
  let strokes;
  let waveform;

  beforeEach(() => {
    // No IntersectionObserver: every tile counts as visible
    vi.stubGlobal('IntersectionObserver', undefined);
    strokes = [];
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function () {
      this.ctx ??= fakeContext(strokes);
      return this.ctx;
    });
  });

  afterEach(() => {
    waveform?.destroy();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const mount = (options, width = 300) => {
    waveform = createWaveform(options);
    document.body.append(waveform.el);
    sizeOf(waveform.el, width);
    return waveform;
  };

  it('reads the range at one column per CSS pixel', async () => {
    const source = levelSource(0.5);
    await mount({ source }).redraw();

    expect(source.read).toHaveBeenCalledWith({ start: 0, end: 10, columns: 300 });
    expect(waveform.el.querySelectorAll('canvas')).toHaveLength(1);
    expect(strokes.length).toBeGreaterThan(0);
  });

  it('reads again only when the range or the width change', async () => {
    const source = levelSource(0.5);
    await mount({ source }).redraw();

    waveform.setHighlight(0, 5);
    await waveform.redraw();
    expect(source.read).toHaveBeenCalledTimes(1);

    waveform.setRange(2, 4);
    await waveform.redraw();
    expect(source.read).toHaveBeenLastCalledWith({ start: 2, end: 4, columns: 300 });

    sizeOf(waveform.el, 200);
    await waveform.redraw();
    expect(source.read).toHaveBeenLastCalledWith({ start: 2, end: 4, columns: 200 });
    expect(source.read).toHaveBeenCalledTimes(3);
  });

  it('draws the latest source when an older read finishes last', async () => {
    let finishOld;
    const old = {
      duration: 10,
      read: ({ columns }) =>
        new Promise(resolve => (finishOld = () => resolve(new Float32Array(columns * 2).fill(0.1))))
    };
    mount({ source: old });

    const pending = waveform.redraw();
    waveform.setSource(levelSource(0.9));
    await waveform.redraw();
    const drawn = strokes.length;

    finishOld();
    await pending;

    expect(strokes).toHaveLength(drawn);
    // The new source's 0.9 peaks reach 2px from the top of the 40px waveform (no CSS:
    // --waveform-scale is 1); the old 0.1 would stop at 18px
    expect(Math.min(...strokes.at(-1).points)).toBeCloseTo(2);
  });

  it('splits a wide waveform into canvases, each reading its own part', async () => {
    const source = levelSource(0.5);
    await mount({ source }, 10000).redraw();

    const lefts = [...waveform.el.querySelectorAll('canvas')].map($tile => $tile.style.left);
    expect(lefts).toEqual(['0px', '4096px', '8192px']);
    expect(source.read.mock.calls.map(([range]) => range)).toEqual([
      { start: 0, end: 4.096, columns: 4096 },
      { start: 4.096, end: 8.192, columns: 4096 },
      { start: 8.192, end: 10, columns: 1808 }
    ]);
  });

  it('is busy until the source first shows, and while the consumer says so', async () => {
    mount({ source: levelSource(0.5) });
    expect(waveform.el.getAttribute('aria-busy')).toBe('true');

    await waveform.redraw();
    expect(waveform.el.hasAttribute('aria-busy')).toBe(false);

    waveform.setLoading(true);
    expect(waveform.el.getAttribute('aria-busy')).toBe('true');

    // A zoom reads again without going back to busy
    waveform.setLoading(false);
    waveform.setRange(0, 5);
    await waveform.redraw();
    expect(waveform.el.hasAttribute('aria-busy')).toBe(false);
  });

  it('strokes the highlight in its own color', async () => {
    mount({ source: levelSource(0.5) });
    waveform.el.style.setProperty('--waveform-color', 'gray');
    waveform.el.style.setProperty('--waveform-highlight-color', 'violet');
    waveform.setHighlight(0, 5);
    await waveform.redraw();

    expect(strokes.map(stroke => stroke.color)).toEqual(['violet', 'gray']);
  });

  it('clears when the source goes away', async () => {
    await mount({ source: levelSource(0.5) }).redraw();

    waveform.setSource(null);
    await waveform.redraw();

    expect(waveform.el.querySelectorAll('canvas')).toHaveLength(0);
  });

  describe('seeking', () => {
    let onSeek;

    beforeEach(() => {
      onSeek = vi.fn();
      mount({ source: levelSource(0.5), label: 'Position', onSeek });
      vi.spyOn(waveform.el, 'getBoundingClientRect').mockReturnValue({ left: 100, width: 300 });
    });

    it('is a slider', () => {
      expect(waveform.el.getAttribute('role')).toBe('slider');
      expect(waveform.el.getAttribute('aria-label')).toBe('Position');
      expect(waveform.el.tabIndex).toBe(0);
    });

    it('reports the time under the pointer, also while dragging', () => {
      waveform.el.dispatchEvent(
        new PointerEvent('pointerdown', { clientX: 250, button: 0, bubbles: true })
      );
      window.dispatchEvent(new PointerEvent('pointermove', { clientX: 1000 }));
      window.dispatchEvent(new PointerEvent('pointerup', { clientX: 1000 }));

      expect(onSeek.mock.calls).toEqual([[5], [10]]);
    });

    it('moves from the highlight end with the keys', () => {
      waveform.setHighlight(0, 4);
      const press = key =>
        waveform.el.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));

      press('ArrowRight');
      press('ArrowLeft');
      press('End');

      expect(onSeek.mock.calls).toEqual([[4.5], [3.5], [10]]);
      expect(waveform.el.getAttribute('aria-valuenow')).toBe('4');
    });
  });

  it('is not focusable without onSeek', () => {
    mount({ source: levelSource(0.5) });

    expect(waveform.el.hasAttribute('role')).toBe(false);
    expect(waveform.el.tabIndex).toBe(-1);
  });

  it('removes itself on destroy', () => {
    mount({ source: levelSource(0.5) });
    waveform.destroy();

    expect(document.querySelector('.waveform')).toBeNull();
    waveform = null;
  });
});
