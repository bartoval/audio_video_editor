// @ts-check

import {
  COMPRESSOR_FIELDS,
  DEESSER_FIELDS,
  GATE_FIELDS,
  createCompressor,
  createDeesser,
  createGate
} from '../../../../project/dynamics';
import { LABEL } from '../../../../config/constants';
import { clamp } from '../../../../lib/utils/animation';

/**
 * @typedef {import('../../../../project/dynamics').Field} Field
 * @typedef {import('../../../../project/dynamics').Gate} Gate
 * @typedef {import('../../../../project/dynamics').Compressor} Compressor
 * @typedef {import('../../../../project/dynamics').Deesser} Deesser
 * @typedef {'gate' | 'compressor' | 'deesser'} SlotType
 * @typedef {Gate | Compressor | Deesser} Slot
 * @typedef {{ gate: Gate | null, compressor: Compressor | null, deesser: Deesser | null }} Slots
 * @typedef {{ gate: number, compressor: number, deesser: number }} Reduction - dB, 0 or below
 *
 * @typedef {Object} FieldRow - a field of a slot as a fader: its steps along the bar
 * @property {string} name
 * @property {string} label
 * @property {string} description
 * @property {number} origin - the step the fill starts from: 0 dB when the range spans it
 * @property {(value: number) => number} position - the step a value sits at
 * @property {(position: number) => number} value - the value at a step, rounded for the ear
 * @property {(value: number) => string} format - the value as shown, with its unit
 * @property {(text: string) => number} parse - a typed value, in the field's unit
 * @property {(position: number, direction: 1 | -1) => number} next - the nearest step that way
 *   holding another value: an arrow key always moves it, however fine the steps
 *
 * @typedef {Object} SlotRows
 * @property {SlotType} type
 * @property {string} title
 * @property {FieldRow[]} shown - in the order of the table
 * @property {FieldRow[]} advanced - under Advanced
 * @property {() => Slot} create - a new slot, as the project would make it
 */

/** Steps along a field's fader */
export const POSITIONS = 400;

/** How a unit's values spread along the fader: times and frequencies crowd their low end */
const TAPERS = { ms: 3, Hz: 2, ':1': 2 };

/** The most reduction a meter shows, dB */
export const REDUCTION_SCALE = 24;

/** The quietest level a meter shows, LUFS */
export const LEVEL_FLOOR = -60;

/**
 * A value rounded for the ear: half decibels; else two figures, no finer than a hundredth
 * @param {number} value
 * @param {string} unit
 */
const round = (value, unit) =>
  // `|| 0`: no "−0 dB"
  (unit === 'dB'
    ? Math.round(value * 2) / 2
    : Math.round(Number(value.toPrecision(2)) * 100) / 100) || 0;

/** A minus sign that reads as one: "−18 dB" */
const minus = (/** @type {string} */ text) => text.replace('-', '−');

/**
 * A field's value as shown: its unit, a sign where the range goes both ways of 0 dB
 * @param {number} value
 * @param {Field} field
 */
export const formatField = (value, { unit, min, max }) => {
  if (unit === ':1') return `${value}:1`;
  if (unit === 'Hz') {
    return value >= 1000 ? `${Number((value / 1000).toPrecision(3))} kHz` : `${value} Hz`;
  }
  const signed = min < 0 && max > 0 && value > 0 ? '+' : '';

  return minus(`${signed}${value} ${unit}`);
};

/**
 * A typed value, in the field's unit: either decimal separator, either minus, "6.5k" for Hz
 * @param {string} text
 */
const parseTyped = text => {
  const typed = text.trim().toLowerCase().replace(',', '.').replace('−', '-');
  const number = parseFloat(typed);

  return /\dk/.test(typed.replace(/\s/g, '')) ? number * 1000 : number;
};

/**
 * A field as a fader, from its table: steps spread by the unit's taper, values rounded for the
 * ear, never past the field's range
 * @param {string} name
 * @param {Field} field
 * @returns {FieldRow}
 */
export const fieldRow = (name, field) => {
  const { min, max, description } = field;
  const taper = TAPERS[/** @type {keyof typeof TAPERS} */ (field.unit)] ?? 1;
  const position = (/** @type {number} */ value) =>
    Math.round(Math.pow(clamp((value - min) / (max - min), 0, 1), 1 / taper) * POSITIONS);
  const value = (/** @type {number} */ step) =>
    clamp(
      round(min + (max - min) * Math.pow(clamp(step / POSITIONS, 0, 1), taper), field.unit),
      min,
      max
    );

  return {
    name,
    label: LABEL.DYNAMICS_FIELDS[/** @type {keyof typeof LABEL.DYNAMICS_FIELDS} */ (name)] ?? name,
    description,
    origin: position(min < 0 && max > 0 ? 0 : min),
    position,
    value,
    format: number => formatField(number, field),
    parse: text => position(parseTyped(text)),
    next: (from, direction) => {
      const current = value(from);
      for (let step = from + direction; step >= 0 && step <= POSITIONS; step += direction) {
        if (value(step) !== current) return step;
      }
      return from;
    }
  };
};

/**
 * A slot's rows: its table's fields in order, those named advanced apart
 * @param {SlotType} type
 * @param {Record<string, Field>} fields
 * @param {string[]} advanced
 * @param {() => Slot} create
 * @returns {SlotRows}
 */
const slotRows = (type, fields, advanced, create) => {
  const rows = Object.entries(fields).map(([name, field]) => fieldRow(name, field));

  return {
    type,
    title: LABEL.DYNAMICS_TITLES[type],
    shown: rows.filter(({ name }) => !advanced.includes(name)),
    advanced: rows.filter(({ name }) => advanced.includes(name)),
    create
  };
};

/** Gate, compressor and de-esser, built from their tables (ADR 017) */
/** @type {SlotRows[]} */
export const DYNAMICS_SLOTS = [
  slotRows('gate', GATE_FIELDS, ['attack', 'hold', 'release'], createGate),
  // Makeup in sight: the clip's volume sits before the chain, so it brings a compressed clip up
  slotRows('compressor', COMPRESSOR_FIELDS, ['knee'], createCompressor),
  slotRows('deesser', DEESSER_FIELDS, [], createDeesser)
];

/**
 * Reduction as shown: one decimal, "−3.6 dB"
 * @param {number} value - dB, 0 or below
 */
export const formatReduction = value =>
  minus(`${(Math.round(value * 10) / 10 || 0).toFixed(1)} dB`);

/**
 * What a slot does, in a few words, for its head when closed: off; else the gate's threshold,
 * the compressor's ratio and what it takes away now, the de-esser's frequency
 * @param {SlotType} type
 * @param {any} slot
 * @param {number | null} reduction - dB now, null while nothing plays
 */
export const summarizeSlot = (type, slot, reduction) => {
  if (!slot.on) return LABEL.DYNAMICS_SUMMARY_OFF;
  if (type === 'gate') return formatField(slot.threshold, GATE_FIELDS.threshold);
  if (type === 'deesser') return formatField(slot.frequency, DEESSER_FIELDS.frequency);
  const ratio = formatField(slot.ratio, COMPRESSOR_FIELDS.ratio);

  return reduction === null ? ratio : `${ratio} · ${formatReduction(reduction)}`;
};

/**
 * How much of a reduction meter a reduction fills
 * @param {number | null} value - dB, 0 or below
 */
export const reductionShare = value =>
  value === null ? null : clamp(-value / REDUCTION_SCALE, 0, 1);

/**
 * How much of a level meter a loudness fills
 * @param {number | null} lufs
 */
export const levelShare = lufs =>
  lufs === null || !Number.isFinite(lufs) ? null : clamp((lufs - LEVEL_FLOOR) / -LEVEL_FLOOR, 0, 1);
