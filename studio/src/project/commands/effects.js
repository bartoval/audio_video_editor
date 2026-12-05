// @ts-check

/**
 * The JSON Schema of effects' values (ADR 009): an EQ and a dynamics slot, as clips and buses
 * hold them
 */
import { EQ_BAND_TYPES, EQ_LIMITS, EQ_SLOPES } from '../eq';
import { boolean, list, number, object, oneOf } from './schema';

export const EQ = {
  anyOf: [
    object({
      on: boolean('false bypasses the EQ'),
      bands: list(
        `filter bands in order, 1 to ${EQ_LIMITS.MAX_BANDS}`,
        object(
          {
            type: oneOf('filter shape', EQ_BAND_TYPES),
            frequency: number('Hz', {
              minimum: EQ_LIMITS.MIN_FREQUENCY,
              maximum: EQ_LIMITS.MAX_FREQUENCY
            }),
            gain: number('dB, for shelves and peaks', {
              minimum: EQ_LIMITS.MIN_GAIN,
              maximum: EQ_LIMITS.MAX_GAIN
            }),
            q: number('width of a peak, resonance of a cut', {
              minimum: EQ_LIMITS.MIN_Q,
              maximum: EQ_LIMITS.MAX_Q
            }),
            on: boolean('false leaves the band out'),
            slope: {
              type: 'number',
              enum: EQ_SLOPES,
              description: 'optional, cuts only: dB per octave (default 12)'
            }
          },
          ['type', 'frequency', 'gain', 'q', 'on']
        )
      )
    }),
    { type: 'null' }
  ],
  description: 'its EQ, or null for none'
};

/**
 * A dynamics slot's schema: its switch and its numbers with their ranges and units, or null
 * @param {string} name
 * @param {Record<string, import('../dynamics').Field>} fields
 * @param {Record<string, import('./schema').JsonSchema>} [more]
 */
export const slotSchema = (name, fields, more = {}) => ({
  anyOf: [
    object({
      on: boolean(`false bypasses the ${name}`),
      ...Object.fromEntries(
        Object.entries(fields).map(([key, { min, max, unit, description }]) => [
          key,
          number(`${unit}: ${description}`, { minimum: min, maximum: max })
        ])
      ),
      ...more
    }),
    { type: 'null' }
  ],
  description: `its ${name}, or null for none`
});
