// @ts-check

import { LABEL } from '../../../../config/constants';
import { DB_STEP } from '../../../../lib/utils/format';
import {
  VOLUME_CEILING,
  VOLUME_FLOOR,
  dbToGain,
  formatVolume,
  gainToDb,
  parseVolume
} from '../../../../lib/audio/volume';

/**
 * @typedef {import('../../../../project/model').Clip} Clip
 *
 * A setting of the clip drawn as a fader in the Inspector
 * @typedef {Object} ClipField
 * @property {'pitch' | 'speed' | 'gain' | 'pan'} name
 * @property {string} label
 * @property {number} min
 * @property {number} max
 * @property {number} step
 * @property {number} [origin] - where the fill starts (default: the minimum)
 * @property {boolean} live - heard while it moves; false: the clip's audio is rendered again,
 *   once, when it is let go
 * @property {(clip: Clip) => number} read - the fader's value for a clip
 * @property {(value: number) => Partial<Clip>} write - the clip's fields for a fader value
 * @property {(value: number) => string} format - the value as shown
 * @property {(text: string) => number} [parse] - a typed value
 */

/** Semitones, signed: "+3 st" */
const formatPitch = (/** @type {number} */ value) => `${value > 0 ? '+' : ''}${value} st`;

/** Pan as shown, -100 to 100: "L20", "C", "R35" */
const formatPan = (/** @type {number} */ value) => {
  if (value === 0) return LABEL.PAN_CENTER;
  return value < 0 ? LABEL.PAN_LEFT(Math.abs(value)) : LABEL.PAN_RIGHT(value);
};

/**
 * A typed pan, as shown (L20, C, R35) or as a number (-20 is left)
 * @param {string} text
 */
const parsePan = text => {
  const typed = text.trim().toUpperCase();
  if (typed === LABEL.PAN_CENTER) return 0;
  const amount = parseFloat(typed.replace(/^[LR]\s*/, '').replace(',', '.'));

  return typed.startsWith('L') ? -amount : amount;
};

/** The clip's faders, by name */
/** @type {Record<ClipField['name'], ClipField>} */
export const CLIP_FIELDS = {
  pitch: {
    name: 'pitch',
    label: LABEL.PITCH,
    min: -12,
    max: 12,
    step: 1,
    origin: 0,
    live: false,
    read: clip => clip.pitch,
    write: value => ({ pitch: value }),
    format: formatPitch
  },
  speed: {
    name: 'speed',
    label: LABEL.SPEED,
    min: 50,
    max: 200,
    step: 1,
    origin: 100,
    live: false,
    // The project keeps a stretch: its inverse is the speed
    read: clip => Math.round(100 / clip.stretch),
    write: value => ({ stretch: 1 / (value / 100) }),
    format: value => `${value}%`
  },
  gain: {
    name: 'gain',
    label: LABEL.VOLUME,
    min: VOLUME_FLOOR,
    max: VOLUME_CEILING,
    step: DB_STEP,
    live: true,
    read: clip => gainToDb(clip.gain),
    write: value => ({ gain: dbToGain(value) }),
    format: formatVolume,
    parse: parseVolume
  },
  pan: {
    name: 'pan',
    label: LABEL.PAN,
    min: -100,
    max: 100,
    step: 1,
    origin: 0,
    live: true,
    read: clip => Math.round(clip.pan * 100),
    write: value => ({ pan: value / 100 }),
    format: formatPan,
    parse: parsePan
  }
};
