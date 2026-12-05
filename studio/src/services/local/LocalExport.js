// @ts-check

import * as LocalMedia from './LocalMedia';
import audioEngine from '../audioEngine';
import { interleave } from './TempWav';
import { mix as mixOf } from '../../project/mix';
import { stemsOf } from '../../project/mixStems';
import { PROJECT_RATE } from '../../lib/audio/engine';
import { toFrames } from '../../lib/audio/engine/context';
import { MAX_WAV_BYTES, seedOf, wavBytes, writeWav } from '../../lib/export/wav';
import { resampled } from '../../lib/export/resample';
import { invalidFormat, presetOf } from '../../lib/export/presets';
import { reportOf } from '../../lib/export/report';
import { muxVideo, videoDuration } from '../../lib/export/muxVideo';
import { LABEL } from '../../config/constants';

/**
 * @typedef {import('../../project/model').Project} Project
 * @typedef {import('../../lib/export/presets').PresetId} PresetId
 * @typedef {import('../../lib/export/presets').ExportFormat} ExportFormat
 * @typedef {import('../../lib/export/report').FileReport} FileReport
 * @typedef {{ url: string, filename: string, type: 'video' | 'audio' }} ExportResult
 * @typedef {ExportResult & { report: FileReport }} ExportedFile
 *
 * How far an export is: the file under way (0 first) of how many, its share done and the
 * whole export's, 0 to 1
 * @typedef {{ file: number, files: number, progress: number, overall: number }} ExportProgress
 */

/**
 * OPFS folder of the exports, written there instead of in memory (ADR 010): one folder in it
 * per tab, so a tab drops only its own export, never one another open tab still shows
 */
const FOLDER = 'exports';
/** This tab's folder in it */
const TAB = crypto.randomUUID();
/** The channels every export has: the mix is stereo */
const CHANNELS = 2;

/** @param {string} tab */
const lockOf = tab => `studio-export:${tab}`;
// Held while this tab is open: a folder whose tab no longer holds its lock is left over
navigator.locks?.request(lockOf(TAB), () => new Promise(() => {}));

/** @type {string[]} the latest export's files' URLs */
let exportUrls = [];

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

/** Drop this tab's latest export, its files and their URLs; other tabs' exports stay */
export async function discardExport() {
  exportUrls.forEach(url => URL.revokeObjectURL(url));
  exportUrls = [];

  const root = await navigator.storage.getDirectory();
  const exports = await root.getDirectoryHandle(FOLDER).catch(() => null);
  if (!exports) return;
  await exports.removeEntry(TAB, { recursive: true }).catch(() => {});
  // The folder itself when no other tab has an export in it
  await root.removeEntry(FOLDER).catch(() => {});
}

/**
 * File names a file system takes, each once: a name used already gets a number
 * @param {string[]} names - without extension
 * @param {string} extension
 */
const filenamesOf = (names, extension) => {
  /** @type {Set<string>} */
  const used = new Set();
  return names.map(name => {
    const base = name.replace(/[\\/:*?"<>|]/g, '-').trim() || 'export';
    let filename = `${base}.${extension}`;
    for (let count = 2; used.has(filename); count++) filename = `${base} (${count}).${extension}`;
    used.add(filename);
    return filename;
  });
};

/**
 * Export a range of the project's audio as WAV files on this device (ADR 022): the mix, or its
 * stems (one file each, `stemsOf`), in a preset's format or the caller's (Custom). Each file is
 * rendered and written a piece at a time (never whole in memory), and reported: its loudness and
 * peaks against the preset, nothing fixed. It replaces the previous export; stopped by the
 * signal, or failed, it leaves no file.
 * @param {{ project: Project, solo?: string[], what?: 'mix' | 'stems', preset?: PresetId,
 *   format?: ExportFormat, range: { start: number, end: number }, masterChain?: boolean,
 *   name?: string, signal?: AbortSignal, onProgress?: (progress: ExportProgress) => void }} options
 *   solo: buses soloed, as heard; format: Custom's; range: seconds, all of the timeline or the
 *   loop or a selection; masterChain: stems through Master's chain, each alone; name: the
 *   files', without extension
 * @returns {Promise<{ files: ExportedFile[] }>}
 */
export async function exportAudio({
  project,
  solo = [],
  what = 'mix',
  preset = 'archive',
  format,
  range,
  masterChain = false,
  name = 'export',
  signal,
  onProgress
}) {
  await discardExport();

  const chosen = presetOf(preset);
  const fileFormat = chosen.format ?? format;
  const invalid = invalidFormat(fileFormat);
  if (invalid) throw new Error(`Cannot export: ${invalid}`);
  const { bits, sampleRate } = /** @type {ExportFormat} */ (fileFormat);

  const mix = mixOf(project, { solo });
  const stems = what === 'stems' ? stemsOf(mix) : null;
  if (stems?.length === 0) throw new Error(LABEL.EXPORT_NO_STEMS);
  const targets = stems
    ? stems.map(stem => ({ target: stem, name: stem.name }))
    : [{ target: /** @type {'master'} */ ('master'), name }];
  const filenames = filenamesOf(
    targets.map(each => (stems ? `${name} - ${each.name}` : each.name)),
    'wav'
  );

  const rendered = Math.max(
    1,
    toFrames(range.end, PROJECT_RATE) - toFrames(range.start, PROJECT_RATE)
  );
  const frames =
    sampleRate === PROJECT_RATE ? rendered : Math.round((rendered * sampleRate) / PROJECT_RATE);
  if (wavBytes({ channels: CHANNELS, frames, bits }) > MAX_WAV_BYTES) {
    throw new Error(LABEL.EXPORT_TOO_LARGE(filenames[0]));
  }

  /** @type {ExportedFile[]} */
  const files = [];
  try {
    for (const [index, { target, name: label }] of targets.entries()) {
      const filename = filenames[index];
      signal?.throwIfAborted();
      const handle = await createFile(filename);
      const writable = await handle.createWritable();
      /** @type {import('../../lib/audio/engine/types').Loudness | null} */
      let loudness = null;
      const pieces = audioEngine.renderPieces(mix, {
        ...range,
        target,
        masterChain,
        signal,
        onLoudness: measured => (loudness = measured)
      });
      const counted = (async function* () {
        let done = 0;
        for await (const piece of pieces) {
          done += piece[0].length;
          const progress = done / rendered;
          onProgress?.({
            file: index,
            files: targets.length,
            progress,
            overall: (index + progress) / targets.length
          });
          yield piece;
        }
      })();
      const samples =
        sampleRate === PROJECT_RATE
          ? (async function* () {
              for await (const piece of counted) yield interleave(piece);
            })()
          : resampled(counted, { from: PROJECT_RATE, to: sampleRate, channels: CHANNELS });
      const { peak, clipped } = await writeWav(samples, writable, {
        sampleRate,
        channels: CHANNELS,
        frames,
        bits,
        seed: seedOf(filename)
      });
      // Stopped after its last piece, it is still stopped
      signal?.throwIfAborted();
      if (!loudness) throw new Error(`"${filename}" was written without its measure`);

      const url = URL.createObjectURL(await handle.getFile());
      exportUrls.push(url);
      files.push({
        url,
        filename,
        type: 'audio',
        report: reportOf({
          filename,
          name: label,
          format: { bits, sampleRate },
          frames,
          loudness,
          measuredAt: PROJECT_RATE,
          peak,
          clipped,
          preset: chosen,
          stem: Boolean(stems)
        })
      });
    }
  } catch (error) {
    await discardExport();
    throw error;
  }
  return { files };
}

/**
 * Export the project on this device: the video with the mix as MP4, or the mix alone as a 16-bit
 * WAV. The mix is written as the engine renders it, never whole in memory. It replaces the
 * previous export; stopped by the signal, or failed, it leaves no file.
 * @param {{ project: Project, duration: number, withVideo: boolean, signal?: AbortSignal }} options
 *   duration: the timeline's, in seconds; an MP4's sound lasts as long as its picture
 * @returns {Promise<ExportResult>}
 */
export async function exportProject({ project, duration, withVideo, signal }) {
  await discardExport();

  const video = withVideo ? await LocalMedia.videoFile() : null;
  if (!video) {
    const { files } = await exportAudio({
      project,
      preset: 'custom',
      format: { bits: 16, sampleRate: PROJECT_RATE },
      range: { start: 0, end: duration },
      signal
    });
    const [{ url, filename, type }] = files;
    return { url, filename, type };
  }

  // An MP4's sound ends with its picture, to the frame (ADR 016, section 5)
  const end = await videoDuration(video);
  const pieces = audioEngine.renderPieces(mixOf(project), { end, signal });
  const format = { sampleRate: PROJECT_RATE, numberOfChannels: CHANNELS };
  const filename = 'export.mp4';
  const handle = await createFile(filename);
  const writable = await handle.createWritable();

  try {
    await muxVideo(video, pieces, format, writable);
  } catch (error) {
    await writable.abort().catch(() => {});
    await discardExport();
    throw error;
  }

  const url = URL.createObjectURL(await handle.getFile());
  exportUrls.push(url);

  return { url, filename, type: 'video' };
}
