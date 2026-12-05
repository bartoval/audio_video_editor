// @ts-check

/**
 * Values computed from the project: never stored, so they cannot disagree with it.
 * @typedef {import('./model').Project} Project
 * @typedef {import('./model').Clip} Clip
 */

export {
  automationAt,
  clipToSource,
  sourceToClip,
  sourceToTimeline,
  timelineToSource
} from './automation';

/**
 * Length of a clip on the timeline: its region times its stretch
 * @param {Clip} clip
 */
export const clipDuration = clip => (clip.source.end - clip.source.start) * clip.stretch;

/** @param {Clip} clip */
export const clipEnd = clip => clip.start + clipDuration(clip);

/**
 * Where the timeline ends: the video, or the last clip when it goes further
 * @param {Project} project
 */
export const projectDuration = project =>
  Object.values(project.clips).reduce(
    (end, clip) => Math.max(end, clipEnd(clip)),
    project.video?.duration ?? 0
  );

/**
 * The clips of a row, by start
 * @param {Project} project
 * @param {string} rowId
 * @returns {Clip[]}
 */
export const rowClips = (project, rowId) =>
  Object.values(project.clips)
    .filter(clip => clip.rowId === rowId)
    .sort((a, b) => a.start - b.start);

/**
 * Whether a row has room for a stretch of time
 * @param {Project} project
 * @param {string} rowId
 * @param {number} start
 * @param {number} end
 * @param {string} [ignoreId] - a clip that does not count (the one being placed)
 */
export const isRowFree = (project, rowId, start, end, ignoreId) =>
  rowClips(project, rowId).every(
    clip => clip.id === ignoreId || clip.start >= end || clipEnd(clip) <= start
  );

/** @param {Project} project @param {string} rowId */
export const rowIndex = (project, rowId) => project.rows.findIndex(row => row.id === rowId);
