// @ts-check

import { effect } from '../../../../lib/signal';
import { eqResponse } from '../../../../lib/audio/eq';
import { EQ_LIMITS, hasGain, hasQ } from '../../../../project/eq';
import { LABEL } from '../../../../config/constants';
import { startDrag } from '../../../../ui';

/**
 * @typedef {import('../../../../project/eq').Eq} Eq
 * @typedef {import('../../../../project/eq').EqBand} EqBand
 *
 * @typedef {Object} EqGraphOptions
 * @property {import('../../../../lib/signal').ReadonlySignal<Eq>} eq - shown as it is
 * @property {import('../../../../lib/signal').ReadonlySignal<boolean>} enabled - a clip is selected
 * @property {import('../../../../lib/signal').ReadonlySignal<boolean>} playing - the spectrum is drawn
 * @property {import('../../../../lib/signal').ReadonlySignal<number | null>} selected
 * @property {{ read: (frequencies: number[]) => number[] | null }} spectrum - what plays now
 * @property {(index: number | null) => void} onSelect
 * @property {(index: number, to: { frequency: number, level?: number }) => void} onBandMove - a
 *   point dragged: its frequency, and the level of the curve wanted there (dB), for bands with
 *   a gain
 * @property {(index: number, fields: Partial<EqBand>) => void} onBandChange - stepped or wheeled
 * @property {() => void} onBandCommit - the move ended
 * @property {(frequency: number, gain: number) => void} onAddBand
 * @property {(index: number) => void} onRemoveBand
 * @property {(index: number | null) => void} onListen - hear only a band while held
 */

const SVG = 'http://www.w3.org/2000/svg';
const HEIGHT = 150;
/** The graph shows -24 to +24 dB */
const RANGE_DB = EQ_LIMITS.MAX_GAIN;
const PAD = 8;
/** Room at both ends of the frequency axis, so the points there show whole */
const PAD_X = 10;
const LOG_MIN = Math.log10(EQ_LIMITS.MIN_FREQUENCY);
const LOG_SPAN = Math.log10(EQ_LIMITS.MAX_FREQUENCY) - LOG_MIN;
const GRID_HZ = [50, 100, 200, 500, 1000, 2000, 5000, 10000];
const GRID_LABELS = { 100: '100', 1000: '1k', 10000: '10k' };
/** Points of the drawn curve, spread evenly on the frequency axis */
const CURVE_POINTS = 160;
const CURVE_HZ = Array.from(
  { length: CURVE_POINTS },
  (_, i) => 10 ** (LOG_MIN + (LOG_SPAN * i) / (CURVE_POINTS - 1))
);
/** The spectrum shows -100 to -20 dB, from the bottom of the graph to its top */
const SPECTRUM_FLOOR = -100;
const SPECTRUM_SPAN = 80;
/** A press moves a point only once the pointer has gone this far, px: a click only selects */
const DRAG_THRESHOLD = 3;
/** A wheel step on a band changes its width by this much */
const WHEEL_Q = 1.1;
/** Wheel steps closer than this are one change */
const WHEEL_COMMIT_MS = 400;

/** @param {number} hz */
const formatHz = hz => (hz >= 1000 ? `${Math.round(hz / 100) / 10} kHz` : `${Math.round(hz)} Hz`);

/** @param {EqBand} band */
const bandLabel = band =>
  `${LABEL.EQ_TYPES[band.type]}: ${formatHz(band.frequency)}` +
  (hasGain(band.type) ? `, ${band.gain > 0 ? '+' : ''}${band.gain} dB` : '');

/** The shape of the EQ, also while bypassed (drawn faint then) */
const shape = (/** @type {Eq} */ eq) => ({ ...eq, on: true });

/**
 * The EQ curve over what plays, with a point per band on it to drag
 * @param {HTMLElement} $parent
 * @param {EqGraphOptions} options
 */
export function createEqGraph($parent, options) {
  const { eq, enabled, playing, selected, spectrum } = options;
  const wrapper = document.createElement('div');
  wrapper.innerHTML = `
    <svg class="eq__graph" data-ref="graph" height="${HEIGHT}" role="group" aria-label="${LABEL.EQ_TITLE}">
      <g class="eq__grid"></g>
      <path class="eq__spectrum"></path>
      <path class="eq__curve"></path>
      <g class="eq__points"></g>
    </svg>
    <p class="eq__hint">${LABEL.EQ_ADD_BAND_HINT}</p>
  `;
  const $graph = /** @type {SVGSVGElement} */ (wrapper.querySelector('svg'));
  const $hint = /** @type {HTMLElement} */ (wrapper.querySelector('.eq__hint'));
  const $grid = /** @type {SVGGElement} */ ($graph.querySelector('.eq__grid'));
  const $spectrum = /** @type {SVGPathElement} */ ($graph.querySelector('.eq__spectrum'));
  const $curve = /** @type {SVGPathElement} */ ($graph.querySelector('.eq__curve'));
  const $points = /** @type {SVGGElement} */ ($graph.querySelector('.eq__points'));
  $parent.append($graph, $hint);

  /** @type {SVGCircleElement[]} */
  const $circles = [];
  let width = 0;
  let frame = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let wheelTimer;

  const x = (/** @type {number} */ hz) =>
    PAD_X + ((Math.log10(hz) - LOG_MIN) / LOG_SPAN) * (width - 2 * PAD_X);
  const hzAt = (/** @type {number} */ px) =>
    10 ** (LOG_MIN + ((px - PAD_X) / (width - 2 * PAD_X)) * LOG_SPAN);
  const y = (/** @type {number} */ db) =>
    HEIGHT / 2 - (Math.max(-RANGE_DB, Math.min(RANGE_DB, db)) / RANGE_DB) * (HEIGHT / 2 - PAD);
  const dbAt = (/** @type {number} */ py) => ((HEIGHT / 2 - py) / (HEIGHT / 2 - PAD)) * RANGE_DB;

  const drawGrid = () => {
    const lines = GRID_HZ.map(hz => {
      const label = GRID_LABELS[/** @type {keyof typeof GRID_LABELS} */ (hz)];
      return (
        `<line x1="${x(hz)}" x2="${x(hz)}" y1="0" y2="${HEIGHT}"></line>` +
        (label ? `<text x="${x(hz) + 3}" y="${HEIGHT - 4}">${label}</text>` : '')
      );
    });
    const levels = [-12, 0, 12].map(
      db =>
        `<line class="${db === 0 ? 'eq__zero' : ''}" x1="0" x2="${width}" y1="${y(db)}" y2="${y(db)}"></line>` +
        `<text x="3" y="${y(db) - 3}">${db > 0 ? '+' : ''}${db}</text>`
    );
    $grid.innerHTML = [...lines, ...levels].join('');
  };

  /** @param {Eq} current */
  const drawCurve = current => {
    const response = eqResponse(shape(current), CURVE_HZ);
    $curve.setAttribute(
      'd',
      response
        .map((db, i) => `${i ? 'L' : 'M'}${x(CURVE_HZ[i]).toFixed(1)},${y(db).toFixed(1)}`)
        .join('')
    );
  };

  /** What plays now, under the curve, every frame while something plays */
  const drawSpectrum = () => {
    frame = requestAnimationFrame(drawSpectrum);
    const levels = width ? spectrum.read(CURVE_HZ) : null;

    if (!levels) {
      $spectrum.removeAttribute('d');
      return;
    }

    const top = (/** @type {number} */ db) =>
      HEIGHT - Math.max(0, Math.min(1, (db - SPECTRUM_FLOOR) / SPECTRUM_SPAN)) * HEIGHT;
    const line = levels.map((db, i) => `L${x(CURVE_HZ[i]).toFixed(1)},${top(db).toFixed(1)}`);
    $spectrum.setAttribute(
      'd',
      `M${x(CURVE_HZ[0])},${HEIGHT}${line.join('')}L${x(CURVE_HZ[CURVE_POINTS - 1])},${HEIGHT}Z`
    );
  };

  /** One circle per band, kept while it is dragged */
  const syncCircles = (/** @type {number} */ count) => {
    while ($circles.length > count) $circles.pop()?.remove();
    while ($circles.length < count) {
      const index = $circles.length;
      const $circle = document.createElementNS(SVG, 'circle');
      $circle.setAttribute('class', 'eq__point');
      $circle.setAttribute('r', '6');
      $circle.setAttribute('tabindex', '0');
      $circle.setAttribute('role', 'slider');
      $circle.addEventListener('pointerdown', event => handlePointerDown(event, index));
      // A double click on a point is two clicks: it neither turns the band off nor adds one
      $circle.addEventListener('dblclick', event => event.stopPropagation());
      $circle.addEventListener('wheel', event => handleWheel(event, index), { passive: false });
      $circle.addEventListener('keydown', event => handleKeyDown(event, index));
      $circle.addEventListener('keyup', handleKeyUp);
      $points.append($circle);
      $circles.push($circle);
    }
  };

  /**
   * Each point on the curve, where its band is: one turned off too (drawn dashed), so no point
   * ever leaves the line
   * @param {Eq} current
   */
  const drawPoints = current => {
    syncCircles(current.bands.length);
    const chosen = selected.peek();
    const levels = eqResponse(
      shape(current),
      current.bands.map(band => band.frequency)
    );
    current.bands.forEach((band, index) => {
      const $circle = $circles[index];
      $circle.setAttribute('cx', String(x(band.frequency)));
      $circle.setAttribute('cy', String(y(levels[index])));
      $circle.classList.toggle('is-off', !band.on);
      $circle.classList.toggle('is-selected', index === chosen);
      // No tooltip: its text changes while dragging and it would jump; the band's fields show the values
      $circle.setAttribute('aria-label', bandLabel(band));
    });
  };

  const draw = () => {
    if (!width) return;
    const current = eq.peek();
    drawCurve(current);
    drawPoints(current);
  };

  /** @param {PointerEvent} event @param {number} index */
  const handlePointerDown = (event, index) => {
    event.preventDefault();
    event.stopPropagation();
    options.onSelect(index);

    // Alt-click: hear only this band while the button is held
    if (event.altKey) {
      options.onListen(index);
      startDrag(event, { onEnd: () => options.onListen(null) });
      return;
    }

    // A band turned off has no say in the curve: it moves in frequency only
    const band = eq.peek().bands[index];
    const gain = band.on && hasGain(band.type);
    const $circle = $circles[index];
    // Where the point was when grabbed: it moves by as much as the pointer, without a jump
    const start = {
      clientX: event.clientX,
      clientY: event.clientY,
      cx: Number($circle.getAttribute('cx')),
      cy: Number($circle.getAttribute('cy'))
    };
    let moved = false;

    startDrag(event, {
      onMove: move => {
        const dx = move.clientX - start.clientX;
        const dy = move.clientY - start.clientY;
        if (!moved && Math.hypot(dx, dy) < DRAG_THRESHOLD) return;
        moved = true;
        options.onBandMove(index, {
          frequency: hzAt(start.cx + dx),
          ...(gain && { level: dbAt(start.cy + dy) })
        });
      },
      onEnd: () => {
        if (moved) options.onBandCommit();
      },
      cursor: 'grabbing'
    });
  };

  /** @param {WheelEvent} event @param {number} index */
  const handleWheel = (event, index) => {
    const band = eq.peek().bands[index];
    if (!band || !hasQ(band.type)) return;
    event.preventDefault();
    options.onBandChange(index, { q: event.deltaY < 0 ? band.q * WHEEL_Q : band.q / WHEEL_Q });
    clearTimeout(wheelTimer);
    wheelTimer = setTimeout(() => options.onBandCommit(), WHEEL_COMMIT_MS);
  };

  /** Arrows move the focused band like a drag: frequency left and right, gain up and down */
  const handleKeyDown = (/** @type {KeyboardEvent} */ event, /** @type {number} */ index) => {
    const band = eq.peek().bands[index];
    if (!band) return;

    if (event.key === 'Delete' || event.key === 'Backspace') {
      event.preventDefault();
      options.onRemoveBand(index);
      return;
    }

    const step = event.shiftKey ? 4 : 1;
    /** @type {Record<string, Partial<EqBand>>} */
    const moves = {
      ArrowLeft: { frequency: band.frequency / 1.05 ** step },
      ArrowRight: { frequency: band.frequency * 1.05 ** step },
      ...(hasGain(band.type) && {
        ArrowUp: { gain: band.gain + 0.5 * step },
        ArrowDown: { gain: band.gain - 0.5 * step }
      })
    };
    const fields = moves[event.key];
    if (!fields) return;
    event.preventDefault();
    options.onSelect(index);
    options.onBandChange(index, fields);
  };

  const handleKeyUp = (/** @type {KeyboardEvent} */ event) => {
    if (event.key.startsWith('Arrow')) options.onBandCommit();
  };

  /** Double-click on the curve, not on a point: a new band there */
  const handleDoubleClick = (/** @type {MouseEvent} */ event) => {
    const rect = $graph.getBoundingClientRect();
    options.onAddBand(hzAt(event.clientX - rect.left), dbAt(event.clientY - rect.top));
  };

  /** A press on the graph, not on a point: no band selected */
  const handlePointerDownOnGraph = () => options.onSelect(null);

  $graph.addEventListener('dblclick', handleDoubleClick);
  $graph.addEventListener('pointerdown', handlePointerDownOnGraph);

  // The grid changes only with the width; the curve and points with every change
  const resize = new ResizeObserver(() => {
    width = $graph.clientWidth;
    drawGrid();
    draw();
  });
  resize.observe($graph);

  const disposers = [
    effect(() => {
      eq.get();
      selected.get();
      if (!width && enabled.peek()) {
        width = $graph.clientWidth;
        if (width) drawGrid();
      }
      $graph.classList.toggle('is-bypassed', !eq.peek().on);
      draw();
    }),
    // The spectrum runs only while something plays
    effect(() => {
      const on = enabled.get() && playing.get();
      cancelAnimationFrame(frame);
      if (on) drawSpectrum();
      else $spectrum.removeAttribute('d');
    })
  ];

  return {
    destroy() {
      clearTimeout(wheelTimer);
      cancelAnimationFrame(frame);
      disposers.forEach(dispose => dispose());
      resize.disconnect();
      $graph.removeEventListener('dblclick', handleDoubleClick);
      $graph.removeEventListener('pointerdown', handlePointerDownOnGraph);
      $graph.remove();
      $hint.remove();
    }
  };
}
