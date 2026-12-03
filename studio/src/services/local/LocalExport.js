// @ts-check

import * as LocalMedia from './LocalMedia';
import audioEngine from '../audioEngine';
import { mix as mixOf } from '../../project/mix';
import { writeWav } from '../../lib/export/wav';
import { muxVideo } from '../../lib/export/muxVideo';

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
 * It replaces the previous export.
 * @param {{ project: Project, duration: number, withVideo: boolean }} options - duration in seconds
 * @returns {Promise<ExportResult>}
 */
export async function exportProject({ project, duration, withVideo }) {
  await discardExport();

  const video = withVideo ? await LocalMedia.videoFile() : null;
  const mix = await audioEngine.renderOffline(mixOf(project), { end: duration });
  const filename = video ? 'export.mp4' : 'export.wav';
  const handle = await createFile(filename);
  const writable = await handle.createWritable();

  try {
    if (video) {
      await muxVideo(video, mix, writable);
    } else {
      await writeWav(mix, writable);
    }
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }

  exportUrl = URL.createObjectURL(await handle.getFile());

  return { url: exportUrl, filename, type: video ? 'video' : 'audio' };
}
