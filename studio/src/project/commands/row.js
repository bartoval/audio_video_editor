// @ts-check

/**
 * Row commands. Rows hold clips; their order is the order on screen.
 * @typedef {import('./helpers').CommandDef} CommandDef
 */
import { newId } from '../model';
import { rowClips, rowIndex } from '../selectors';
import { hasRow } from './helpers';
import { number, object, string } from './schema';

const INDEX = number('position, 0 = top', { minimum: 0 });

/** @param {import('../model').Project} project @param {unknown} index */
const invalidIndex = (project, index, last = project.rows.length) =>
  Number.isInteger(index) &&
  /** @type {number} */ (index) >= 0 &&
  /** @type {number} */ (index) <= last
    ? null
    : `index must be 0 to ${last}`;

/** @type {Record<string, CommandDef>} */
export const rowCommands = {
  'row.add': {
    description: 'Add an empty row',
    schema: object(
      {
        id: string('optional: id of the row'),
        index: { ...INDEX, description: 'optional: its position, 0 = top (default: last)' }
      },
      []
    ),
    prepare: (project, command) => ({
      ...command,
      id: command.id ?? newId(),
      index: command.index ?? project.rows.length
    }),
    validate: (project, { id, index }) =>
      hasRow(project, id) ? `A row with id "${id}" exists` : invalidIndex(project, index),
    apply: (project, { id, index }) => {
      const rows = [...project.rows];
      rows.splice(index, 0, { id });

      return { project: { ...project, rows }, inverse: [{ type: 'row.remove', rowId: id }] };
    }
  },

  'row.remove': {
    description: 'Remove an empty row',
    schema: object({ rowId: string('id of the row') }),
    validate: (project, { rowId }) =>
      !hasRow(project, rowId)
        ? `No row with id "${rowId}"`
        : rowClips(project, rowId).length > 0
          ? 'The row has clips: move or remove them first'
          : null,
    apply: (project, { rowId }) => ({
      project: { ...project, rows: project.rows.filter(row => row.id !== rowId) },
      inverse: [{ type: 'row.add', id: rowId, index: rowIndex(project, rowId) }]
    })
  },

  'row.move': {
    description: 'Move a row up or down',
    schema: object({ rowId: string('id of the row'), index: INDEX }),
    validate: (project, { rowId, index }) =>
      hasRow(project, rowId)
        ? invalidIndex(project, index, project.rows.length - 1)
        : `No row with id "${rowId}"`,
    apply: (project, { rowId, index }) => {
      const from = rowIndex(project, rowId);
      const rows = [...project.rows];
      const [row] = rows.splice(from, 1);
      rows.splice(index, 0, row);

      return { project: { ...project, rows }, inverse: [{ type: 'row.move', rowId, index: from }] };
    }
  }
};
