// @ts-check

/**
 * The dynamics of a clip (ADR 017): gate, compressor and de-esser, a slot each, played by the
 * WASM mixer (ADR 024). Plain data, saved with the project; null: the slot is empty.
 */

/**
 * @typedef {Object} Gate
 * @property {boolean} on - false = bypass
 * @property {number} threshold - dB: the level that opens it; it closes 3 dB below
 * @property {number} depth - dB: how far it turns the clip down while closed
 * @property {number} attack - ms: how fast it opens
 * @property {number} hold - ms: how long it stays open once the level falls below where it closes
 * @property {number} release - ms: how fast it closes
 */

/** @typedef {'afterEq' | 'beforeEq'} CompressorPlace */

/**
 * @typedef {Object} Compressor
 * @property {boolean} on
 * @property {number} threshold - dB
 * @property {number} ratio - dB in for each dB out, above the threshold
 * @property {number} attack - ms
 * @property {number} release - ms
 * @property {number} knee - dB: width of the soft knee around the threshold
 * @property {number} makeup - dB: gain after the reduction
 * @property {CompressorPlace} place - after the EQ, or before it
 */

/**
 * @typedef {Object} Deesser
 * @property {boolean} on
 * @property {number} frequency - Hz: where its high band starts
 * @property {number} amount - dB: the most it turns the high band down
 */

/**
 * Master's limiter (ADR 028): the last of its effects, so that no sample, and no peak between
 * samples, goes over its ceiling
 * @typedef {Object} Limiter
 * @property {boolean} on
 * @property {number} gain - dB into it
 * @property {number} ceiling - dBTP: the most its output reaches
 * @property {number} release - ms: how fast it lets go
 */

/**
 * A number a slot holds: its range, its value in a new slot, its unit and what it does
 * @typedef {{ min: number, max: number, value: number, unit: string, description: string }} Field
 */

/** @type {Record<Exclude<keyof Gate, 'on'>, Field>} */
export const GATE_FIELDS = {
  threshold: { min: -80, max: 0, value: -45, unit: 'dB', description: 'the level that opens it' },
  depth: {
    min: -80,
    max: 0,
    value: -20,
    unit: 'dB',
    description: 'how far it turns the clip down while closed'
  },
  attack: { min: 0.05, max: 50, value: 1, unit: 'ms', description: 'how fast it opens' },
  hold: {
    min: 0,
    max: 500,
    value: 50,
    unit: 'ms',
    description: 'how long it stays open once the level falls 3 dB below the threshold'
  },
  release: { min: 5, max: 2000, value: 150, unit: 'ms', description: 'how fast it closes' }
};

/** @type {Record<Exclude<keyof Compressor, 'on' | 'place'>, Field>} */
export const COMPRESSOR_FIELDS = {
  threshold: {
    min: -48,
    max: 0,
    value: -18,
    unit: 'dB',
    description: 'the level above which it turns the clip down'
  },
  ratio: {
    min: 1,
    max: 20,
    value: 3,
    unit: ':1',
    description: 'dB in for each dB out, above the threshold'
  },
  attack: { min: 0.1, max: 100, value: 10, unit: 'ms', description: 'how fast it turns down' },
  release: { min: 10, max: 1000, value: 100, unit: 'ms', description: 'how fast it lets go' },
  knee: {
    min: 0,
    max: 24,
    value: 6,
    unit: 'dB',
    description: 'width of the soft knee around the threshold'
  },
  makeup: { min: -12, max: 24, value: 0, unit: 'dB', description: 'gain after the reduction' }
};

/** @type {CompressorPlace[]} */
export const COMPRESSOR_PLACES = ['afterEq', 'beforeEq'];

/** @type {Record<Exclude<keyof Deesser, 'on'>, Field>} */
export const DEESSER_FIELDS = {
  frequency: {
    min: 2000,
    max: 12000,
    value: 6500,
    unit: 'Hz',
    description: 'where its high band starts'
  },
  amount: {
    min: 0,
    max: 12,
    value: 6,
    unit: 'dB',
    description: 'the most it turns the high band down'
  }
};

/** @type {Record<Exclude<keyof Limiter, 'on'>, Field>} */
export const LIMITER_FIELDS = {
  gain: { min: -12, max: 24, value: 0, unit: 'dB', description: 'gain into it' },
  ceiling: {
    min: -6,
    max: 0,
    value: -1,
    unit: 'dBTP',
    description: 'the most its output reaches, between samples too'
  },
  release: { min: 10, max: 1000, value: 100, unit: 'ms', description: 'how fast it lets go' }
};

/** @param {Record<string, Field>} fields */
export const values = fields =>
  Object.fromEntries(Object.entries(fields).map(([name, field]) => [name, field.value]));

/** @returns {Gate} */
export const createGate = () => /** @type {Gate} */ ({ on: true, ...values(GATE_FIELDS) });

/** @returns {Compressor} */
export const createCompressor = () =>
  /** @type {Compressor} */ ({ on: true, ...values(COMPRESSOR_FIELDS), place: 'afterEq' });

/** @returns {Deesser} */
export const createDeesser = () => /** @type {Deesser} */ ({ on: true, ...values(DEESSER_FIELDS) });

/** @returns {Limiter} */
export const createLimiter = () => /** @type {Limiter} */ ({ on: true, ...values(LIMITER_FIELDS) });

const CREATE = { gate: createGate, compressor: createCompressor, deesser: createDeesser };

/**
 * What a clip without the slot shows to set, and plays as nothing: its defaults, off. A slot
 * equal to it is no change from none.
 * @param {'gate' | 'compressor' | 'deesser'} type
 */
export const restingSlot = type => ({ ...CREATE[type](), on: false });

/**
 * Why a slot's value cannot be used, or null
 * @param {string} name
 * @param {any} value
 * @param {Record<string, Field>} fields
 * @returns {string | null}
 */
export const invalidSlot = (name, value, fields) => {
  if (!value || typeof value !== 'object') return `${name} must be an object, or null to remove it`;
  if (typeof value.on !== 'boolean') return `${name}.on must be true or false`;
  for (const [key, { min, max, unit }] of Object.entries(fields)) {
    const number = value[key];
    if (typeof number !== 'number' || !Number.isFinite(number) || number < min || number > max) {
      return `${name}.${key} must be ${min} to ${max} ${unit}`;
    }
  }
  return null;
};

/** @param {any} gate */
export const invalidGate = gate => invalidSlot('gate', gate, GATE_FIELDS);

/** @param {any} compressor */
export const invalidCompressor = compressor =>
  invalidSlot('compressor', compressor, COMPRESSOR_FIELDS) ??
  (COMPRESSOR_PLACES.includes(compressor.place)
    ? null
    : `compressor.place must be ${COMPRESSOR_PLACES.join(' or ')}`);

/** @param {any} deesser */
export const invalidDeesser = deesser => invalidSlot('deesser', deesser, DEESSER_FIELDS);

/**
 * Only a slot's own fields, so nothing else is saved with it
 * @param {Record<string, any>} value
 * @param {Record<string, Field>} fields
 */
export const cleanSlot = (value, fields) => ({
  on: value.on,
  ...Object.fromEntries(Object.keys(fields).map(key => [key, value[key]]))
});

/** @param {Gate} gate @returns {Gate} */
export const cleanGate = gate => /** @type {Gate} */ (cleanSlot(gate, GATE_FIELDS));

/** @param {Compressor} compressor @returns {Compressor} */
export const cleanCompressor = compressor =>
  /** @type {Compressor} */ ({
    ...cleanSlot(compressor, COMPRESSOR_FIELDS),
    place: compressor.place
  });

/** @param {Deesser} deesser @returns {Deesser} */
export const cleanDeesser = deesser => /** @type {Deesser} */ (cleanSlot(deesser, DEESSER_FIELDS));
