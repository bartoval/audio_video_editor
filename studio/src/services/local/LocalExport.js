// @ts-check

import * as LocalMedia from './LocalMedia';
import audioEngine from '../audioEngine';
import { mix as mixOf } from '../../project/mix';
import { PROJECT_RATE } from '../../lib/audio/engine';
import { writeWav } from '../../lib/export/wav';
import { muxVideo, videoDuration } from '../../lib/export/muxVideo';

/**
 * @typedef {import('../../project/model').Project} Project
 * @typedef {{ url: string, filename: string, type: 'video' | 'audio' }} ExportResult
 */

/**
 * OPFS folder of the exports, written there instead of in memory (ADR 010): one folder in it
 * per tab, so a tab drops only its own export, never one another open tab still shows
 */
const FOLDER = 'exports';
/** This tab's folder in it */
const TAB = crypto.randomUUID();

/** @param {string} tab */
const lockOf = tab => `studio-export:${tab}`;
// Held while this tab is open: a folder whose tab no longer holds its lock is left over
navigator.locks?.request(lockOf(TAB), () => new Promise(() => {}));

/** @type {string | null} */
let exportUrl = null;

/**
 * The exports of tabs that are closed (and files of the time before tabs had folders): nothing
 * can show or download them any more
 * @param {FileSystemDirectoryHandle} exports
 */
const dropLeftovers = async exports => {
  if (!navigator.locks) return;
  const held = new Set(((await navigator.locks.query()).held ?? []).map(lock => lock.name));
  // Listed first: a folder changes under a listing that removes as it goes
  const names = [];
  for await (const name of exports.keys()) names.push(name);
  for (const name of names) {
    if (name !== TAB && !held.has(lockOf(name))) {
      await exports.removeEntry(name, { recursive: true }).catch(() => {});
    }
  }
};

/** @param {string} name */
const createFile = async name => {
  const root = await navigator.storage.getDirectory();
  const exports = await root.getDirectoryHandle(FOLDER, { create: true });
  await dropLeftovers(exports);
  const folder = await exports.getDirectoryHandle(TAB, { create: true });

  return folder.getFileHandle(name, { create: true });
};

/** Drop this tab's latest export, its file and its URL; other tabs' exports stay */
export async function discardExport() {
  if (exportUrl) {
    URL.revokeObjectURL(exportUrl);
    exportUrl = null;
  }

  const root = await navigator.storage.getDirectory();
  const exports = await root.getDirectoryHandle(FOLDER).catch(() => null);
  if (!exports) return;
  await exports.removeEntry(TAB, { recursive: true }).catch(() => {});
  // The folder itself when no other tab has an export in it
  await root.removeEntry(FOLDER).catch(() => {});
}

/**
 * Export the project on this device: the video with the mix as MP4, or the mix alone as WAV.
 * The mix is written as the engine renders it, never whole in memory. It replaces the previous
 * export; stopped by the signal, or failed, it leaves no file.
 * @param {{ project: Project, duration: number, withVideo: boolean, signal?: AbortSignal }} options
 *   duration: the timeline's, in seconds; an MP4's sound lasts as long as its picture
 * @returns {Promise<ExportResult>}
 */
export async function exportProject({ project, duration, withVideo, signal }) {
  await discardExport();

  const video = withVideo ? await LocalMedia.videoFile() : null;
  // An MP4's sound ends with its picture, to the frame (ADR 016, section 5)
  const end = video ? await videoDuration(video) : duration;
  const pieces = audioEngine.renderPieces(mixOf(project), { end, signal });
  const format = { sampleRate: PROJECT_RATE, numberOfChannels: 2 };
  const filename = video ? 'export.mp4' : 'export.wav';
  const handle = await createFile(filename);
  const writable = await handle.createWritable();

  try {
    if (video) {
      await muxVideo(video, pieces, format, writable);
    } else {
      const frames = Math.max(1, Math.round(end * PROJECT_RATE));
      await writeWav(pieces, writable, { ...format, frames });
    }
  } catch (error) {
    await writable.abort().catch(() => {});
    await discardExport();
    throw error;
  }

  exportUrl = URL.createObjectURL(await handle.getFile());

  return { url: exportUrl, filename, type: video ? 'video' : 'audio' };
}
