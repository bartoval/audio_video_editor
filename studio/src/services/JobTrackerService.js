// @ts-check
import { toMegabytes } from '../lib/utils/format';

/**
 * Long jobs that run while the tab is open: stem separation, scene detection. Each shows its
 * progress where it was started (the library item, the video) and can be cancelled there.
 * They end with the tab.
 *
 * @typedef {'stems' | 'scenes'} JobType
 *
 * @typedef {Object} TrackedJob
 * @property {string} jobId
 * @property {JobType} type
 * @property {string} target - what it works on: the library audio (stems), the project (scenes)
 * @property {number} progress - 0 to 1
 * @property {{ received: number, total: number }} [download] - bytes of what it downloads before
 *   its work (the stems' model), while it does
 */

/** @type {Map<string, TrackedJob>} */
const jobs = new Map();

/** @type {Map<string, () => void>} cancels each job */
const cancels = new Map();

/** @type {Set<(jobs: TrackedJob[]) => void>} */
const listeners = new Set();

const notify = () => {
  const list = getJobs();
  listeners.forEach(listener => listener(list));
};

const remove = (/** @type {string} */ jobId) => {
  jobs.delete(jobId);
  cancels.delete(jobId);
  notify();
};

/**
 * Track a new job; cancelling it calls `onCancel`
 * @param {string} jobId
 * @param {{ type: JobType, target: string }} job
 * @param {{ onCancel: () => void }} options
 */
export const track = (jobId, { type, target }, { onCancel }) => {
  jobs.set(jobId, { jobId, type, target, progress: 0 });
  cancels.set(jobId, onCancel);
  notify();
};

/**
 * A job's progress, in whole percents: finer steps would redraw its bar for nothing. Its
 * download, if any, is over.
 * @param {string} jobId
 * @param {number} progress 0 to 1
 */
export const setProgress = (jobId, progress) => {
  const job = jobs.get(jobId);
  const rounded = Math.round(progress * 100) / 100;
  if (!job || (rounded === job.progress && !job.download)) return;
  jobs.set(jobId, { ...job, progress: rounded, download: undefined });
  notify();
};

/**
 * What a job downloads before its work, in whole megabytes: finer steps would redraw its bar
 * for nothing
 * @param {string} jobId
 * @param {number} received
 * @param {number} total
 */
export const setDownload = (jobId, received, total) => {
  const job = jobs.get(jobId);
  if (!job || (job.download && toMegabytes(job.download.received) === toMegabytes(received)))
    return;
  jobs.set(jobId, { ...job, download: { received, total } });
  notify();
};

/**
 * A job ended (done, failed or cancelled): its owner has reported the outcome
 * @param {string} jobId
 */
export const finish = jobId => {
  if (jobs.has(jobId)) remove(jobId);
};

/**
 * Stop a job the user no longer wants
 * @param {string} jobId
 */
export const cancel = jobId => {
  cancels.get(jobId)?.();
  finish(jobId);
};

/**
 * The job of this type running on this target, if any
 * @param {JobType} type
 * @param {string} target
 * @returns {TrackedJob | undefined}
 */
export const find = (type, target) =>
  getJobs().find(job => job.type === type && job.target === target);

/** @returns {TrackedJob[]} */
export const getJobs = () => Array.from(jobs.values());

/**
 * Hear every change of the jobs (started, progress, ended)
 * @param {(jobs: TrackedJob[]) => void} listener
 * @returns {() => void} unsubscribe
 */
export const subscribe = listener => {
  listeners.add(listener);

  return () => listeners.delete(listener);
};
