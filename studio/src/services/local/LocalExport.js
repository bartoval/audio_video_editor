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

/** OPFS folder holding the latest export, written there instead of in memory (ADR 010) */
const FOLDER = 'exports';

/** @type {string | null} */
let exportUrl = null;

/** @param {string} name */
const createFile = async name => {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(FOLDER, { create: true });

  return folder.getFileHandle(name, { create: true });
};

/** Drop the latest export, its file and its URL */
export async function discardExport() {
  if (exportUrl) {
    URL.revokeObjectURL(exportUrl);
    exportUrl = null;
  }

  const root = await navigator.storage.getDirectory();
  await root.removeEntry(FOLDER, { recursive: true }).catch(() => {});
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
