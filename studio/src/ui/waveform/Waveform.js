// @ts-check
import { startDrag } from '../drag/startDrag';
import { clamp } from '../../lib/utils/animation';

/**
 * Where a waveform reads its data: any audio, as min/max columns over a time range.
 * @typedef {Object} WaveformSource
 * @property {number} duration - seconds
 * @property {(range: { start: number, end: number, columns: number }) => Float32Array | Promise<Float32Array>} read
 *   interleaved max/min per column, in [-1, 1], all channels merged
 */

/**
 * @typedef {Object} WaveformOptions
 * @property {WaveformSource | null} [source]
 * @property {number} [start] - source seconds at the left edge (default 0)
 * @property {number} [end] - source seconds at the right edge (default: the source duration)
 * @property {string} [label] - accessible name, used when the waveform is seekable
 * @property {string} [className] - extra classes for the root
 * @property {(time: number) => void} [onSeek] - a pointer or key picked a time (source seconds);
 *   makes the waveform a slider
 */

/** Width of one canvas in CSS pixels: browsers cap the size of a single canvas */
const TILE = 4096;
/** Tiles this close to the viewport are drawn ahead of a scroll */
const PREFETCH = '0px 100%';
/** Share of the visible range one arrow key moves */
const KEY_STEP = 1 / 20;

/**
 * Whether an element is within the prefetch distance of the window (ignores clipping
 * by scroll containers: the observer corrects it)
 * @param {Element} $element
 */
const nearViewport = $element => {
  const rect = $element.getBoundingClientRect();
  const { innerWidth, innerHeight } = window;

  return (
    rect.right >= -innerWidth &&
    rect.left <= 2 * innerWidth &&
    rect.bottom >= 0 &&
    rect.top <= innerHeight
  );
};

/**
 * One canvas of the waveform, with the columns it last read.
 * @typedef {Object} Tile
 * @property {HTMLCanvasElement} $canvas
 * @property {number} left - CSS pixels from the waveform's left edge
 * @property {number} width - CSS pixels
 * @property {Float32Array | null} data
 * @property {string} key - what `data` was read for
 * @property {number} request - id of the latest read (older ones are dropped)
 * @property {boolean} visible - near the viewport: drawn; away from it: pixels released
 */

/**
 * A time range of an audio source drawn as min/max columns, one per CSS pixel.
 * The width is split into canvases drawn only near the viewport, each reading its own
 * part of the source, so any width costs about one screen of pixels. It reads again only
 * when the range, the width or the source change, and redraws on resize.
 * The look comes from CSS: --waveform-color, --waveform-highlight-color,
 * --waveform-line-width, --waveform-scale; while loading, --waveform-busy-color.
 * @param {WaveformOptions} [options]
 */
export function createWaveform({
  source = null,
  start = 0,
  end,
  label = '',
  className = '',
  onSeek
} = {}) {
  const $el = document.createElement('div');
  $el.className = ['waveform', className].filter(Boolean).join(' ');

  let rangeStart = start;
  /** @type {number | undefined} */
  let rangeEnd = end;
  /** @type {{ start: number, end: number } | null} */
  let highlight = null;
  /** Bumped when the source or its audio change: every tile reads again */
  let version = 0;
  let width = 0;
  let height = 0;
  let frame = 0;
  let look = { color: '', highlightColor: '', lineWidth: 1, gain: 1 };
  /** Something of the current source is on screen */
  let painted = false;
  /** The consumer says the audio is being prepared (e.g. a stretch) */
  let loading = false;
  /** @type {Tile[]} */
  const tiles = [];
  /** @type {(() => void) | null} */
  let cancelDrag = null;

  const range = () => ({ start: rangeStart, end: rangeEnd ?? source?.duration ?? 0 });

  /** aria-busy while loading or before the source first shows: style it as a skeleton */
  const syncBusy = () => {
    if (loading || (source && !painted)) {
      $el.setAttribute('aria-busy', 'true');
    } else {
      $el.removeAttribute('aria-busy');
    }
  };

  const readLook = () => {
    const style = getComputedStyle($el);

    look = {
      color: style.getPropertyValue('--waveform-color').trim(),
      highlightColor: style.getPropertyValue('--waveform-highlight-color').trim(),
      lineWidth: parseFloat(style.getPropertyValue('--waveform-line-width')) || 1,
      gain: parseFloat(style.getPropertyValue('--waveform-scale')) || 1
    };
  };

  /**
   * @param {CanvasRenderingContext2D} ctx
   * @param {Float32Array} data
   * @param {number} from - first column
   * @param {number} to - column after the last
   * @param {number} mid - vertical center: full scale is mid above and below
   */
  const trace = (ctx, data, from, to, mid) => {
    ctx.moveTo(from, mid);

    for (let i = from; i < to; i++) {
      ctx.lineTo(i, mid - clamp(data[i << 1] * look.gain, -1, 1) * mid);
      ctx.lineTo(i, mid - clamp(data[(i << 1) + 1] * look.gain, -1, 1) * mid);
    }

    ctx.lineTo(to, mid);
  };

  /** @param {Tile} tile */
  const paint = tile => {
    const { $canvas, data, left, width: tileWidth } = tile;
    const dpr = window.devicePixelRatio || 1;
    const pixelWidth = Math.round(tileWidth * dpr);
    const pixelHeight = Math.round(height * dpr);

    if ($canvas.width !== pixelWidth || $canvas.height !== pixelHeight) {
      $canvas.width = pixelWidth;
      $canvas.height = pixelHeight;
    }

    const ctx = $canvas.getContext('2d');

    if (!ctx || !data) {
      ctx?.clearRect(0, 0, pixelWidth, pixelHeight);

      return;
    }

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, tileWidth, height);
    ctx.lineWidth = look.lineWidth;
    // The path turns back on itself at every column: miter joins would spike past the peaks
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';

    const { start: s, end: e } = range();
    const toX = time => ((time - s) / (e - s)) * width - left;
    const count = data.length >> 1;
    const from = highlight ? clamp(toX(highlight.start), 0, tileWidth) : tileWidth;
    const to = highlight ? clamp(toX(highlight.end), from, tileWidth) : tileWidth;

    // Base color outside the highlight, highlight color inside: each part clipped
    for (const { x, w, stroke } of [
      { x: 0, w: from, stroke: look.color },
      { x: from, w: to - from, stroke: look.highlightColor },
      { x: to, w: tileWidth - to, stroke: look.color }
    ]) {
      if (w <= 0) {
        continue;
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(x, 0, w, height);
      ctx.clip();
      ctx.beginPath();
      trace(
        ctx,
        data,
        Math.max(0, Math.floor(x) - 1),
        Math.min(count, Math.ceil(x + w) + 1),
        height / 2
      );

      ctx.strokeStyle = stroke;
      ctx.stroke();
      ctx.restore();
    }
  };

  /**
   * Read the tile's part of the source if it changed, then paint it
   * @param {Tile} tile
   */
  const draw = async tile => {
    if (!tile.visible || !source) {
      return;
    }

    const { start: s, end: e } = range();
    const from = s + (tile.left / width) * (e - s);
    const to = s + ((tile.left + tile.width) / width) * (e - s);
    const key = `${version}:${tile.width}:${from}:${to}`;

    if (key !== tile.key) {
      const request = ++tile.request;
      let data = null;

      try {
        data = await source.read({ start: from, end: to, columns: tile.width });
      } catch {
        data = null;
      }

      if (request !== tile.request) {
        return;
      }

      tile.data = data;
      tile.key = key;
    }

    if (tile.visible && tiles.includes(tile)) {
      paint(tile);

      if (!painted && tile.data) {
        painted = true;
        syncBusy();
      }
    }
  };

  /** @param {Tile} tile */
  const release = tile => {
    tile.$canvas.width = 0;
    tile.$canvas.height = 0;
  };

  const observer =
    typeof IntersectionObserver === 'undefined'
      ? null
      : new IntersectionObserver(
          entries => {
            for (const entry of entries) {
              const tile = tiles.find(item => item.$canvas === entry.target);

              if (!tile) {
                continue;
              }

              tile.visible = entry.isIntersecting;

              if (tile.visible) {
                draw(tile);
              } else {
                release(tile);
              }
            }
          },
          { rootMargin: PREFETCH }
        );

  /** Match the tiles to the current width; a tile whose size changed reads again */
  const layout = () => {
    const { start: s, end: e } = range();
    const count = source && width > 0 && height > 0 && e > s ? Math.ceil(width / TILE) : 0;

    while (tiles.length < count) {
      const $canvas = document.createElement('canvas');
      $canvas.className = 'waveform__tile';
      $canvas.width = 0;
      $canvas.height = 0;
      $el.append($canvas);
      observer?.observe($canvas);
      tiles.push({ $canvas, left: -1, width: 0, data: null, key: '', request: 0, visible: false });
    }

    while (tiles.length > count) {
      const tile = /** @type {Tile} */ (tiles.pop());
      tile.request++;
      observer?.unobserve(tile.$canvas);
      tile.$canvas.remove();
    }

    tiles.forEach((tile, index) => {
      const left = index * TILE;
      const tileWidth = Math.min(TILE, width - left);

      if (tile.left !== left || tile.width !== tileWidth) {
        const isNew = tile.left < 0;

        tile.left = left;
        tile.width = tileWidth;
        tile.$canvas.style.left = `${left}px`;
        tile.$canvas.style.width = `${tileWidth}px`;

        // The observer answers on a later frame: guess now so the first draw is not late
        if (isNew) {
          tile.visible = !observer || nearViewport(tile.$canvas);
        }
      }
    });
  };

  /** Lay out the tiles and draw the visible ones; resolves once they are painted */
  const update = async () => {
    cancelAnimationFrame(frame);
    frame = 0;
    width = Math.round($el.clientWidth);
    height = $el.clientHeight;
    readLook();
    layout();
    await Promise.all(tiles.map(draw));
  };

  const schedule = () => {
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        update();
      });
    }
  };

  const syncValue = () => {
    if (!onSeek) {
      return;
    }

    const { start: s, end: e } = range();
    const value = highlight ? highlight.end : s;

    $el.setAttribute('aria-valuemin', String(s));
    $el.setAttribute('aria-valuemax', String(e));
    $el.setAttribute('aria-valuenow', String(Math.round(value * 100) / 100));
    $el.setAttribute('aria-valuetext', `${value.toFixed(1)} s`);
  };

  /** @param {number} time */
  const seek = time => {
    const { start: s, end: e } = range();

    if (e > s) {
      onSeek?.(clamp(time, s, e));
    }
  };

  /** @param {number} clientX */
  const seekAt = clientX => {
    const rect = $el.getBoundingClientRect();
    const { start: s, end: e } = range();

    if (rect.width > 0) {
      seek(s + clamp((clientX - rect.left) / rect.width, 0, 1) * (e - s));
    }
  };

  /** @param {PointerEvent} event */
  const handlePointerDown = event => {
    if (event.button !== 0) {
      return;
    }

    seekAt(event.clientX);
    cancelDrag = startDrag(event, {
      onMove: move => seekAt(move.clientX),
      onEnd: () => {
        cancelDrag = null;
      }
    });
  };

  /** @param {KeyboardEvent} event */
  const handleKeydown = event => {
    const { start: s, end: e } = range();
    const value = highlight ? highlight.end : s;
    const step = (e - s) * KEY_STEP;
    const next = {
      ArrowLeft: value - step,
      ArrowDown: value - step,
      ArrowRight: value + step,
      ArrowUp: value + step,
      Home: s,
      End: e
    }[event.key];

    if (next !== undefined) {
      event.preventDefault();
      seek(next);
    }
  };

  const resizeObserver =
    typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule);
  resizeObserver?.observe($el);

  if (onSeek) {
    $el.setAttribute('role', 'slider');
    $el.tabIndex = 0;

    if (label) {
      $el.setAttribute('aria-label', label);
    }

    $el.addEventListener('pointerdown', handlePointerDown);
    $el.addEventListener('keydown', handleKeydown);
    syncValue();
  }

  syncBusy();

  return {
    el: $el,

    /**
     * @param {WaveformSource | null} next
     * @param {{ start?: number, end?: number }} [nextRange] - default: the whole source
     */
    setSource(next, { start: s = 0, end: e } = {}) {
      source = next;
      rangeStart = s;
      rangeEnd = e;
      version++;
      painted = false;
      syncBusy();
      syncValue();
      schedule();
    },

    /**
     * @param {number} s
     * @param {number} e
     */
    setRange(s, e) {
      rangeStart = s;
      rangeEnd = e;
      syncValue();
      schedule();
    },

    /**
     * Draw [start, end] in the highlight color, e.g. the played part of a player.
     * @param {number} s
     * @param {number} e
     */
    setHighlight(s, e) {
      highlight = { start: s, end: e };
      syncValue();
      schedule();
    },

    clearHighlight() {
      highlight = null;
      syncValue();
      schedule();
    },

    /**
     * Mark the audio as being prepared (aria-busy), e.g. while it is rendered again
     * @param {boolean} isLoading
     */
    setLoading(isLoading) {
      loading = isLoading;
      syncBusy();
    },

    /** The source data changed (e.g. a new stretch): read it again */
    refresh() {
      version++;
      schedule();
    },

    /** Draw now instead of on the next frame; resolves once painted */
    redraw: update,

    destroy() {
      cancelAnimationFrame(frame);
      tiles.forEach(tile => tile.request++);
      observer?.disconnect();
      resizeObserver?.disconnect();
      cancelDrag?.();
      $el.removeEventListener('pointerdown', handlePointerDown);
      $el.removeEventListener('keydown', handleKeydown);
      $el.remove();
    }
  };
}
