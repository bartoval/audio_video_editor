// @ts-check

/**
 * Immutable updates of the project: each returns a new project and shares what it
 * did not touch, so subscribers can compare parts by reference.
 * @typedef {import('../model').Project} Project
 * @typedef {import('../model').Clip} Clip
 * @typedef {import('../model').Marker} Marker
 */

/**
 * @typedef {{ type: string } & Record<string, any>} Command
 *
 * @typedef {Object} CommandDef
 * @property {string} description - what it does, for the UI and for an agent
 * @property {import('./schema').JsonSchema} schema - its arguments (JSON Schema, ADR 009)
 * @property {boolean} [internal] - used as an inverse only: not offered to callers
 * @property {(project: Project, command: Command) => Command} [prepare] - fills generated
 *   ids, so a redo makes the same objects
 * @property {(project: Project, command: Command) => string | null} validate - why it
 *   cannot run, or null
 * @property {(project: Project, command: Command) => { project: Project, inverse: Command[] }} apply
 */

/** @param {Project} project @param {Clip} clip @returns {Project} */
export const putClip = (project, clip) => ({
  ...project,
  clips: { ...project.clips, [clip.id]: clip }
});

/** @param {Project} project @param {string} clipId @returns {Project} */
export const dropClip = (project, clipId) => {
  const { [clipId]: _removed, ...clips } = project.clips;

  return { ...project, clips };
};

/** @param {Project} project @param {Marker[]} markers @returns {Project} */
export const withMarkers = (project, markers) => ({
  ...project,
  markers: [...markers].sort((a, b) => a.time - b.time)
});

/**
 * The clip a command names, or why there is none
 * @param {Project} project
 * @param {Command} command
 * @returns {string | null}
 */
export const missingClip = (project, command) =>
  project.clips[command.clipId] ? null : `No clip with id "${command.clipId}"`;

/** @param {Project} project @param {string} rowId */
export const hasRow = (project, rowId) => project.rows.some(row => row.id === rowId);
