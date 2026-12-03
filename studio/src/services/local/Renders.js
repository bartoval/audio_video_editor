// @ts-check

import IndexedDB, { STORES } from './IndexedDB';
import * as LocalMedia from './LocalMedia';
import * as WaveformPeaks from './WaveformPeaks';
import { renderId } from '../../lib/audio/renderId';

/** @typedef {import('../../project/model').Project} Project */

/**
 * Ids of the renders a project's clips play; a clip at its own speed and pitch plays the file
 * itself (lib/audio/nodes/Buffer)
 * @param {Project} project
 * @returns {Set<string>}
 */
export const usedRenders = project =>
  new Set(
    Object.values(project.clips)
      .filter(clip => clip.stretch !== 1 || clip.pitch)
      .map(clip =>
        renderId({
          audioId: clip.audioId,
          start: clip.source.start,
          end: clip.source.end,
          stretch: clip.stretch,
          pitch: clip.pitch
        })
      )
  );

/**
 * Delete the stored renders of a project that its clips do not use, with their peaks. Run when
 * the project opens: undo history is empty then, and a render is a cache, made again from its
 * region if a clip asks for it (ADR 008, 5b).
 * @param {string} uuid
 * @param {Project} project
 * @returns {Promise<number>} how many were deleted
 */
export async function dropUnusedRenders(uuid, project) {
  const used = usedRenders(project);
  const unused = (await LocalMedia.list(uuid)).filter(
    record => record.kind === 'derived' && !used.has(record.id)
  );

  for (const record of unused) {
    await IndexedDB.getInstance().delete(STORES.LOCAL_MEDIA, record.key);
    await WaveformPeaks.remove(uuid, record.id);
  }

  return unused.length;
}

/**
 * Delete every stored render, of any project, except those the open project plays now. Renders
 * are a cache: an undo or another project that needs one makes it again from its region.
 * @param {string} uuid - the open project
 * @param {Project} project - as it is now, unsaved changes included
 * @returns {Promise<number>} how many were deleted
 */
export async function dropRendersNotPlaying(uuid, project) {
  const used = usedRenders(project);
  const records = await IndexedDB.getInstance().getAll(STORES.LOCAL_MEDIA);
  const unused = records.filter(
    record => record.kind === 'derived' && !(record.workspaceUuid === uuid && used.has(record.id))
  );

  for (const record of unused) {
    await IndexedDB.getInstance().delete(STORES.LOCAL_MEDIA, record.key);
    await WaveformPeaks.remove(record.workspaceUuid, record.id);
  }

  return unused.length;
}
