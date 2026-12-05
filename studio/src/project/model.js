// @ts-check

/**
 * The project as plain data (ADR 008): what Save writes and commands change.
 * Values that can be computed (a clip's length, the timeline's length) are not stored:
 * see selectors.js.
 */
import { TRACKS } from '../config/constants';
import { DEFAULT_FADE_CURVE, FADE_CURVES } from './fades';
import { MASTER, createMaster } from './buses';

/** @typedef {import('./fades').FadeCurve} FadeCurve */

/**
 * @typedef {Object} Clip
 * @property {string} id
 * @property {string} rowId
 * @property {string} audioId - library audio it plays
 * @property {string} label
 * @property {number} start - timeline seconds
 * @property {{ start: number, end: number }} source - region of the library audio, in its seconds
 * @property {number} stretch - output length / region length (0.5-2, steps of 0.01)
 * @property {number} pitch - semitones
 * @property {number} gain - linear: 0 (silent) to LIMITS.MAX_GAIN (+12 dB); 1 as recorded
 * @property {number} pan - -1 (left) to 1 (right)
 * @property {boolean} muted
 * @property {number} fadeIn - seconds
 * @property {number} fadeOut - seconds
 * @property {FadeCurve} fadeInCurve
 * @property {FadeCurve} fadeOutCurve
 * @property {import('./eq').Eq | null} eq - its EQ, null for none (ADR 014)
 * @property {import('./dynamics').Gate | null} gate - its dynamics' slots, null for none (ADR 017)
 * @property {import('./dynamics').Compressor | null} compressor
 * @property {import('./dynamics').Deesser | null} deesser
 * @property {import('./automation').Automation} automation - lanes by parameter (ADR 027): the
 *   clip's values moved in time, anchored to its audio
 * @property {string} output - the bus it goes to (ADR 028): Master by default
 * @property {Array<{ to: string, gain: number }>} sends - part of it sent to other buses, dB,
 *   taken after its effects and its pan (it has no fader after them)
 */

/**
 * @typedef {Object} Marker
 * @property {string} id
 * @property {number} time - timeline seconds
 * @property {string} label
 * @property {'user' | 'scene'} type
 */

/**
 * @typedef {Object} Project
 * @property {7} version - 3: pan is a StereoPannerNode position; 4: edge fades (ADR 015);
 *   5: clips have gate, compressor and de-esser slots (ADR 017); 6: clips have automation
 *   (ADR 027); 7: buses, clips' outputs and sends (ADR 028)
 * @property {{ duration: number, displayAspectRatio: string } | null} video - facts of the
 *   video file, read from it when the project opens (not saved)
 * @property {number} bpm
 * @property {Array<{ id: string }>} rows - in display order
 * @property {Record<string, Clip>} clips
 * @property {import('./buses').Bus[]} buses - in the Mixer's order, Master last (ADR 028)
 * @property {Marker[]} markers - by time
 * @property {boolean} edgeFades - a short fade at each clip edge with a shorter one, so that no
 *   cut clicks (ADR 015)
 */

export const PROJECT_VERSION = 7;

export const LIMITS = {
  MIN_STRETCH: TRACKS.MIN_STRETCH_FACTOR,
  MAX_STRETCH: TRACKS.MAX_STRETCH_FACTOR,
  MIN_PITCH: -12,
  MAX_PITCH: 12,
  /** A clip's gain at its loudest: +12 dB, linear (the owner's choice) */
  MAX_GAIN: 10 ** (12 / 20),
  MIN_BPM: 20,
  MAX_BPM: 300,
  /** Shortest piece a split or a cut leaves */
  MIN_CLIP_DURATION: TRACKS.MIN_CUT_DURATION,
  /** Markers closer than this are at the same place */
  MARKER_SPACING: 0.1,
  /** Buses of a project, Master included; effects on a bus; sends of a clip or a bus */
  MAX_BUSES: 64,
  MAX_INSERTS: 8,
  MAX_SENDS: 8,
  /** A send's level, dB */
  MIN_SEND_GAIN: -80,
  MAX_SEND_GAIN: 12
};

/** @returns {Project} */
export const createProject = () => ({
  version: PROJECT_VERSION,
  video: null,
  bpm: 120,
  rows: [],
  clips: {},
  markers: [],
  edgeFades: true,
  buses: [createMaster()]
});

/**
 * A clip with every field set: the defaults of a clip just taken from the library
 * @param {Partial<Clip> & Pick<Clip, 'id' | 'rowId' | 'audioId' | 'source'>} fields
 * @returns {Clip}
 */
export const createClip = fields => ({
  label: '',
  start: 0,
  stretch: 1,
  pitch: 0,
  gain: 1,
  pan: 0,
  muted: false,
  fadeIn: 0,
  fadeOut: 0,
  fadeInCurve: DEFAULT_FADE_CURVE,
  fadeOutCurve: DEFAULT_FADE_CURVE,
  eq: null,
  gate: null,
  compressor: null,
  deesser: null,
  automation: {},
  output: MASTER,
  sends: [],
  ...fields,
  source: { ...fields.source }
});

/**
 * A stretch the clip can take: within the limits, in steps of 0.01 (the audio is
 * rendered, and exported, at exactly this value)
 * @param {number} value
 */
export const fitStretch = value => {
  const clamped = Math.max(LIMITS.MIN_STRETCH, Math.min(LIMITS.MAX_STRETCH, Number(value) || 1));

  return Math.round(clamped * 100) / 100;
};

/**
 * @param {unknown} value
 * @returns {value is number}
 */
export const isFiniteNumber = value => typeof value === 'number' && Number.isFinite(value);

/** @param {unknown} value */
export const isFadeCurve = value => /** @type {string[]} */ (FADE_CURVES).includes(String(value));

/** A new id: the browser's random UUID */
export const newId = () => crypto.randomUUID();
