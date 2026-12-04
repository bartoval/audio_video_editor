// @ts-check

/**
 * The project as saved on this device: the project document (ADR 008, markers included).
 * Projects not saved since the project document came keep their clips (`tracks`) and
 * `markers`, read by migrateProject.
 * @param {{ project?: object, tracks?: object[], markers?: object[] }} data
 */
export const savedState = ({ project, tracks, markers }) =>
  // The facts of the video file (project.video) are read from the file each time it
  // opens: a saved copy would only fall behind
  project
    ? { project: { ...project, video: null } }
    : { tracks: tracks || [], markers: markers || [] };

/**
 * Whether a project record holds a saved project
 * @param {Record<string, any> | null | undefined} record
 */
export const hasSavedState = record =>
  Boolean(record && ('project' in record || 'tracks' in record));
