// @ts-check

/**
 * Every command the project knows (ADR 008)
 * @typedef {import('./helpers').CommandDef} CommandDef
 */
import { busCommands } from './bus';
import { clipCommands } from './clip';
import { markerCommands } from './marker';
import { projectCommands } from './project';
import { rowCommands } from './row';

/** @type {Record<string, CommandDef>} */
export const COMMANDS = {
  ...clipCommands,
  ...busCommands,
  ...rowCommands,
  ...markerCommands,
  ...projectCommands
};

/**
 * What callers can do: each command, what it does and its arguments (JSON Schema)
 * @param {Record<string, CommandDef>} [commands]
 */
export const describeCommands = (commands = COMMANDS) =>
  Object.entries(commands)
    .filter(([, def]) => !def.internal)
    .map(([type, { description, schema }]) => ({ type, description, schema }));
