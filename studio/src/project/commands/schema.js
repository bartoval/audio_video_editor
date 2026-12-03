// @ts-check

/**
 * JSON Schema for command arguments (ADR 009): what a command takes, for an agent's
 * tools and for people. `validate()` still guards every call.
 * @typedef {Record<string, any>} JsonSchema
 */

/**
 * @param {Record<string, JsonSchema>} properties
 * @param {string[]} [required]
 * @returns {JsonSchema}
 */
export const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false
});

/** @param {string} description @param {{ minimum?: number, maximum?: number }} [range] */
export const number = (description, range = {}) => ({ type: 'number', description, ...range });

/** @param {string} description */
export const string = description => ({ type: 'string', description });

/** @param {string} description */
export const boolean = description => ({ type: 'boolean', description });

/** @param {string} description @param {string[]} values */
export const oneOf = (description, values) => ({ type: 'string', enum: values, description });

/** @param {string} description @param {JsonSchema} items */
export const list = (description, items) => ({ type: 'array', description, items });
