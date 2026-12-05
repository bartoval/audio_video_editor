// @ts-check

/**
 * A clip's automation (ADR 027): for a parameter, a lane of points that move it away from the
 * clip's own value. A point is [sourceSeconds, offset]: anchored to the library audio, so it stays
 * on the same sound through a trim, a split, a cut, a slip and a change of speed. Between points
 * the offset is linear in the parameter's scale; before the first the first holds, after the last
 * the last. A switch's lane holds absolute steps (0 or 1), not offsets.
 */
import { LIMITS } from './model';
import { COMPRESSOR_FIELDS, DEESSER_FIELDS, GATE_FIELDS } from './dynamics';

/** @typedef {import('./model').Clip} Clip */
/** @typedef {Array<[number, number]>} Lane - [source seconds, offset], by time */
/** @typedef {Record<string, Lane>} Automation */

/**
 * What can be automated: a number or a switch; its scale (an offset of x is ×10^(x/20) for dB,
 * +x for linear, ×2^x for octaves); its range; the clip field it belongs to
 * @typedef {Object} Automatable
 * @property {'number' | 'switch'} kind
 * @property {'db' | 'linear' | 'octave' | 'switch'} scale
 * @property {number} min
 * @property {number} max
 * @property {'gain' | 'pan' | 'eq' | 'gate' | 'compressor' | 'deesser'} owner
 * @property {string | null} field - the slot's field; null for gain and pan
 * @property {string} unit - of the value and, but for dB and octaves, of the offset
 */

/** A slot's on/off */
const switchOf = (/** @type {Automatable['owner']} */ owner) =>
  /** @type {Automatable} */ ({
    kind: 'switch',
    scale: 'switch',
    min: 0,
    max: 1,
    owner,
    field: 'on',
    unit: ''
  });

/**
 * A slot's numbers, from its table (dynamics.js)
 * @param {'gate' | 'compressor' | 'deesser'} owner
 * @param {Record<string, import('./dynamics').Field>} fields
 * @param {Record<string, Automatable['scale']>} [scales]
 */
const numbersOf = (owner, fields, scales = {}) =>
  Object.fromEntries(
    Object.entries(fields).map(([field, { min, max, unit }]) => [
      `${owner}.${field}`,
      /** @type {Automatable} */ ({
        kind: 'number',
        scale: scales[field] ?? 'linear',
        min,
        max,
        owner,
        field,
        unit
      })
    ])
  );

/**
 * Everything a lane can move. Not here: pitch and speed (they render the audio again), fades,
 * the compressor's place, and single EQ bands (no stable id yet).
 * @type {Record<string, Automatable>}
 */
export const AUTOMATABLE = {
  gain: {
    kind: 'number',
    scale: 'db',
    min: 0,
    max: LIMITS.MAX_GAIN,
    owner: 'gain',
    field: null,
    unit: 'dB'
  },
  pan: { kind: 'number', scale: 'linear', min: -1, max: 1, owner: 'pan', field: null, unit: '' },
  'eq.on': switchOf('eq'),
  'gate.on': switchOf('gate'),
  'compressor.on': switchOf('compressor'),
  'deesser.on': switchOf('deesser'),
  ...numbersOf('gate', GATE_FIELDS),
  ...numbersOf('compressor', COMPRESSOR_FIELDS),
  ...numbersOf('deesser', DEESSER_FIELDS, { frequency: 'octave' })
};

/** The parameters in a fixed order: the mixer knows each by its place here (abi.h) */
export const AUTOMATION_PARAMS = Object.keys(AUTOMATABLE);

/** Most points a lane holds */
export const MAX_POINTS = 1024;

/** A range's edges: ramps of this much timeline time, outside the range, s */
export const RANGE_RAMP = 0.02;

/**
 * The clip's own value of a parameter (a switch: 1 on, 0 off); null when its slot is empty
 * @param {Clip} clip
 * @param {string} param
 * @returns {number | null}
 */
export function baseOf(clip, param) {
  const { owner, field, kind } = AUTOMATABLE[param];
  if (owner === 'gain' || owner === 'pan') return clip[owner];
  const slot = /** @type {Record<string, any> | null} */ (clip[owner]);
  if (!slot) return null;
  return kind === 'switch' ? (slot.on ? 1 : 0) : slot[/** @type {string} */ (field)];
}

/**
 * The value an offset gives, in the parameter's scale (a switch: the step itself)
 * @param {number} base
 * @param {number} offset
 * @param {Automatable['scale']} scale
 */
export function valueOf(base, offset, scale) {
  if (scale === 'db') return base * 10 ** (offset / 20);
  if (scale === 'octave') return base * 2 ** offset;
  if (scale === 'switch') return offset;
  return base + offset;
}

/**
 * The offset that gives a value; null when none can (a gain from silence)
 * @param {number} base
 * @param {number} value
 * @param {Automatable['scale']} scale
 */
export function offsetOf(base, value, scale) {
  if (scale === 'switch') return value;
  if (scale === 'linear') return value - base;
  if (base <= 0 || value <= 0) return base === value ? 0 : null;
  return scale === 'db' ? 20 * Math.log10(value / base) : Math.log2(value / base);
}

/**
 * A lane's offset at a source time: linear between points (a switch: the last step)
 * @param {Lane} lane
 * @param {number} time - source seconds
 * @param {'number' | 'switch'} kind
 */
export function laneAt(lane, time, kind) {
  if (time <= lane[0][0]) return lane[0][1];
  const last = lane.length - 1;
  if (time >= lane[last][0]) return lane[last][1];
  let low = 0;
  let high = last;
  while (high - low > 1) {
    const middle = (low + high) >> 1;
    if (lane[middle][0] <= time) low = middle;
    else high = middle;
  }
  const [t0, v0] = lane[low];
  const [t1, v1] = lane[high];
  return kind === 'switch' ? v0 : v0 + ((v1 - v0) * (time - t0)) / (t1 - t0);
}

// --- Time: the timeline's, the clip's (from its start) and the library audio's ---

/** @param {Clip} clip @param {number} source - seconds of the library audio */
export const sourceToClip = (clip, source) => (source - clip.source.start) * clip.stretch;

/** @param {Clip} clip @param {number} time - seconds from the clip's start */
export const clipToSource = (clip, time) => clip.source.start + time / clip.stretch;

/** @param {Clip} clip @param {number} source */
export const sourceToTimeline = (clip, source) => clip.start + sourceToClip(clip, source);

/** @param {Clip} clip @param {number} time - timeline seconds */
export const timelineToSource = (clip, time) => clipToSource(clip, time - clip.start);

/**
 * A parameter's value where the timeline is, as it plays: the clip's value moved by its lane,
 * kept within its range (a switch: on or off); null when its slot is empty
 * @param {Clip} clip
 * @param {string} param
 * @param {number} time - timeline seconds
 * @returns {number | boolean | null}
 */
export function automationAt(clip, param, time) {
  const base = baseOf(clip, param);
  if (base === null) return null;
  const { kind, scale, min, max } = AUTOMATABLE[param];
  const lane = clip.automation?.[param];
  const offset = lane
    ? laneAt(lane, timelineToSource(clip, time), kind)
    : kind === 'switch'
      ? base
      : 0;
  const value = Math.min(max, Math.max(min, valueOf(base, offset, scale)));
  return kind === 'switch' ? value === 1 : value;
}

// --- Writing ---

/**
 * Why a lane cannot be used, or null
 * @param {string} param
 * @param {unknown} points
 * @returns {string | null}
 */
export function invalidLane(param, points) {
  const automatable = AUTOMATABLE[param];
  if (!automatable) return `param must be one of ${AUTOMATION_PARAMS.join(', ')}`;
  if (!Array.isArray(points) || points.length === 0)
    return `${param}: points must be a list of [time, value]`;
  if (points.length > MAX_POINTS) return `${param}: at most ${MAX_POINTS} points`;
  for (const [index, point] of points.entries()) {
    if (!Array.isArray(point) || point.length !== 2 || !point.every(Number.isFinite)) {
      return `${param}: point ${index + 1} must be [time, value], finite numbers`;
    }
    if (index > 0 && point[0] <= points[index - 1][0]) {
      return `${param}: points must be in order of time, one at each time`;
    }
    if (automatable.kind === 'switch' && point[1] !== 0 && point[1] !== 1) {
      return `${param}: a switch's points are 0 (off) or 1 (on)`;
    }
  }
  return null;
}

/**
 * Why a clip's automation cannot be kept, or null: each lane valid, and its slot there
 * @param {Clip} clip
 * @returns {string | null}
 */
export function invalidAutomation(clip) {
  const automation = clip.automation;
  if (automation === undefined) return null;
  if (!automation || typeof automation !== 'object') return 'automation must be an object';
  for (const [param, points] of Object.entries(automation)) {
    const error = invalidLane(param, points) ?? missingSlot(clip, param);
    if (error) return error;
  }
  return null;
}

/**
 * Why a parameter cannot be automated on this clip: its slot is empty
 * @param {Clip} clip
 * @param {string} param
 */
export function missingSlot(clip, param) {
  const { owner } = AUTOMATABLE[param];
  return baseOf(clip, param) === null ? `The clip has no ${owner}: add one first` : null;
}

/** A lane as data the project keeps: its points copied */
export const cleanLane = (/** @type {Lane} */ lane) =>
  /** @type {Lane} */ (lane.map(([time, value]) => [time, value]));

/**
 * The automation without some lanes: those of a slot removed
 * @param {Automation} automation
 * @param {(param: string) => boolean} drop
 */
export const withoutLanes = (automation, drop) =>
  Object.fromEntries(Object.entries(automation).filter(([param]) => !drop(param)));

/** Two values the same to the last few bits: a point between them changes nothing */
const near = (/** @type {number} */ a, /** @type {number} */ b) =>
  Math.abs(a - b) <= 1e-12 * Math.max(1, Math.abs(a), Math.abs(b));

/**
 * A lane with only the points that shape it: none at the same time, none on a straight line
 * between its neighbours (a switch: none that repeats the step before), none before or after a
 * flat end; null when it moves nothing from `neutral` (the offset 0, or a switch's own state)
 * @param {Lane} lane - by time
 * @param {'number' | 'switch'} kind
 * @param {number} neutral
 * @returns {Lane | null}
 */
export function simplify(lane, kind, neutral) {
  /** @type {Lane} */
  let points = [];
  for (const point of lane) {
    if (points.length && points[points.length - 1][0] === point[0])
      points[points.length - 1] = point;
    else points.push(point);
  }
  if (kind === 'switch') {
    points = points.filter((point, i) => i === 0 || point[1] !== points[i - 1][1]);
  } else {
    let changed = true;
    while (changed && points.length > 2) {
      changed = false;
      for (let i = 1; i < points.length - 1; i++) {
        const [[t0, v0], [t1, v1], [t2, v2]] = [points[i - 1], points[i], points[i + 1]];
        if (near(v1, v0 + ((v2 - v0) * (t1 - t0)) / (t2 - t0))) {
          points.splice(i, 1);
          changed = true;
          break;
        }
      }
    }
    // A flat start or end: the first and the last values hold anyway
    while (points.length > 1 && near(points[0][1], points[1][1])) points.shift();
    while (points.length > 1 && near(points[points.length - 1][1], points[points.length - 2][1]))
      points.pop();
  }
  if (points.every(([, value]) => (kind === 'switch' ? value === neutral : near(value, neutral))))
    return null;
  return points;
}

/**
 * A lane with a plateau: `value` from `start` to `end` (source seconds); outside, the curve as it
 * was, joined by ramps of `ramp` source seconds lying outside the range (a switch steps at the
 * edges: no ramp). Null when the lane then moves nothing.
 * @param {Lane | undefined} lane
 * @param {{ start: number, end: number }} range - source seconds
 * @param {number} value - an offset, or a switch's 0 or 1
 * @param {{ kind: 'number' | 'switch', neutral: number, ramp: number }} options
 * @returns {Lane | null}
 */
export function writeRange(lane, { start, end }, value, { kind, neutral, ramp }) {
  const at = (/** @type {number} */ time) => (lane ? laneAt(lane, time, kind) : neutral);
  const before = at(start - ramp);
  const after = kind === 'switch' ? at(end) : at(end + ramp);
  const outside = (lane ?? []).filter(
    ([time]) => time < start - ramp || time > (kind === 'switch' ? end : end + ramp)
  );
  /** @type {Lane} */
  const plateau =
    kind === 'switch'
      ? [
          [start - ramp, before],
          [start, value],
          [end, after]
        ]
      : [
          [start - ramp, before],
          [start, value],
          [end, value],
          [end + ramp, after]
        ];
  const points = [...outside, ...plateau].sort((a, b) => a[0] - b[0]);
  return simplify(points, kind, neutral);
}
