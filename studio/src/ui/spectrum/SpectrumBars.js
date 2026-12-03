// @ts-check

/**
 * @typedef {{ bins: number, read: (levels: Uint8Array) => void }} SpectrumSource
 *   read fills `levels` (low to high frequencies) with how loud each band is now, 0 to 255
 *
 * @typedef {Object} SpectrumBars
 * @property {HTMLCanvasElement} el
 * @property {(source: SpectrumSource) => void} start - follow the source, every frame
 * @property {() => void} stop - back to the resting bars
 * @property {() => void} destroy
 */

/** Bars across the canvas; each gathers a range of bands, wider toward the highs */
const BARS = 16;
/** Most music lives in the lower bands: the top quarter of the spectrum is left out */
const USED_SHARE = 0.75;
/** Height of a bar at rest, as a share of the canvas */
const REST = 0.08;

/**
 * Which bands each bar shows: ranges that grow toward the high frequencies, as hearing does
 * @param {number} bins
 * @returns {Array<[number, number]>} [first, end) of each bar
 */
const barRanges = bins => {
  const used = Math.max(BARS, Math.floor(bins * USED_SHARE));

  return Array.from({ length: BARS }, (_, bar) => {
    const first = Math.max(0, Math.floor(used ** (bar / BARS)) - 1);
    const end = Math.floor(used ** ((bar + 1) / BARS));

    return /** @type {[number, number]} */ ([first, Math.max(first + 1, end)]);
  });
};

/**
 * How loud a player sounds, band by band: bars that rest low and rise with the sound while it
 * runs. The canvas draws at a fixed resolution and fills the place it is given; its `color` is
 * the bars' (--spectrum-color).
 * @param {{ className?: string, width?: number, height?: number }} [options] - width, height:
 *   the drawing resolution, twice the shown size for dense screens
 * @returns {SpectrumBars}
 */
export function createSpectrumBars({ className = '', width = 144, height = 48 } = {}) {
  const el = document.createElement('canvas');
  el.className = ['spectrum', className].filter(Boolean).join(' ');
  el.setAttribute('aria-hidden', 'true');
  el.width = width;
  el.height = height;

  let frame = 0;
  /** @type {SpectrumSource | null} */
  let source = null;
  let levels = new Uint8Array(0);
  /** @type {Array<[number, number]>} */
  let ranges = [];

  const gap = Math.max(1, Math.round(width / BARS / 4));
  const barWidth = (width - gap * (BARS - 1)) / BARS;

  /** @param {(bar: number) => number} share - each bar's height, 0 to 1 */
  const paint = share => {
    const context = el.getContext('2d');
    if (!context) return;

    context.clearRect(0, 0, width, height);
    // The colour as CSS resolves it on the page
    context.fillStyle = getComputedStyle(el).color;
    for (let bar = 0; bar < BARS; bar++) {
      const barHeight = Math.max(REST, share(bar)) * height;
      context.fillRect(bar * (barWidth + gap), height - barHeight, barWidth, barHeight);
    }
  };

  const rest = () => paint(() => REST);

  const draw = () => {
    frame = requestAnimationFrame(draw);
    if (!source) return;

    source.read(levels);
    paint(bar => {
      const [first, end] = ranges[bar];
      let sum = 0;
      for (let band = first; band < end; band++) sum += levels[band];

      return sum / (end - first) / 255;
    });
  };

  const stop = () => {
    cancelAnimationFrame(frame);
    frame = 0;
    source = null;
    rest();
  };

  // At rest from the start, once the page gives it its colour
  frame = requestAnimationFrame(rest);

  return {
    el,

    start(next) {
      cancelAnimationFrame(frame);
      source = next;
      levels = new Uint8Array(next.bins);
      ranges = barRanges(next.bins);
      draw();
    },

    stop,

    destroy() {
      cancelAnimationFrame(frame);
      source = null;
      el.remove();
    }
  };
}
