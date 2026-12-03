// @ts-check

/**
 * StorageUsage - the space each project takes on this device, file by file, and the ways to
 * free it: caches that are made again on their own, files no clip plays, whole projects.
 */

import IndexedDB, { STORES } from './IndexedDB';
import * as LocalMedia from './LocalMedia';
import { dropRendersNotPlaying, dropUnusedRenders } from './Renders';
import { clearThumbnails, clearWaveforms } from './Storage';
import { migrateProject } from '../../project/migrate';
import { LABEL } from '../../config/constants';

/** @typedef {import('../../project/model').Project} Project */

/**
 * @typedef {Object} StoredFile
 * @property {string} id - local media id
 * @property {'audio' | 'video'} kind
 * @property {string} name
 * @property {number} size - bytes
 * @property {number} clips - clips of the project that play it (0 for the video)
 *
 * @typedef {Object} ProjectUsage
 * @property {string} uuid
 * @property {string} title
 * @property {boolean} isOpen
 * @property {StoredFile[]} files - largest first
 * @property {number} caches - bytes of renders, waveforms and thumbnails, made again when needed
 * @property {number} total - bytes
 *
 * @typedef {Object} OpenProject
 * @property {string} uuid
 * @property {Project} project - as it is now, unsaved changes included
 *
 * @typedef {(uuid: string) => Promise<Record<string, any> | null>} SavedProjectReader
 *   the project as last saved on this device (api.savedProject)
 */

const db = () => IndexedDB.getInstance();

/** @param {unknown} value - bytes of the blobs and binary arrays inside a stored record */
const bytesOf = value => {
  if (!value || typeof value !== 'object') return 0;
  if (value instanceof Blob) return value.size;
  if (value instanceof ArrayBuffer || ArrayBuffer.isView(value)) return value.byteLength;

  return Object.values(value).reduce((sum, item) => sum + bytesOf(item), 0);
};

/**
 * @param {Record<string, any>[]} records
 * @returns {Map<string, number>} bytes by project
 */
const bytesByProject = records => {
  const sizes = new Map();
  for (const record of records) {
    sizes.set(record.workspaceUuid, (sizes.get(record.workspaceUuid) ?? 0) + bytesOf(record));
  }

  return sizes;
};

/**
 * How many clips play each library audio
 * @param {Project | null | undefined} project
 * @returns {Map<string, number>}
 */
const clipsByAudio = project => {
  const counts = new Map();
  for (const clip of Object.values(project?.clips ?? {})) {
    counts.set(clip.audioId, (counts.get(clip.audioId) ?? 0) + 1);
  }

  return counts;
};

/**
 * The project of each uuid: the open one as it is now, the others as last saved
 * @param {string} uuid
 * @param {OpenProject} open
 * @param {SavedProjectReader} readSaved
 * @returns {Promise<Project | null>}
 */
const projectOf = async (uuid, open, readSaved) => {
  if (uuid === open.uuid) return open.project;

  const saved = await readSaved(uuid);

  return saved ? migrateProject(saved).project : null;
};

/**
 * The projects on this device with what each keeps, largest first
 * @param {OpenProject} open
 * @param {SavedProjectReader} readSaved
 * @returns {Promise<ProjectUsage[]>}
 */
export async function usage(open, readSaved) {
  const [workspaces, media, peaks, thumbnails] = await Promise.all([
    IndexedDB.getAllWorkspaces(),
    db().getAll(STORES.LOCAL_MEDIA),
    db().getAll(STORES.WAVEFORM_PEAKS),
    db().getAll(STORES.VIDEO_THUMBS)
  ]);
  const peakBytes = bytesByProject(peaks);
  const thumbBytes = bytesByProject(thumbnails);
  const projects = workspaces.filter(record => !('data' in record) && !record.deleted);

  const result = await Promise.all(
    projects.map(async ({ uuid, title }) => {
      const clips = clipsByAudio(await projectOf(uuid, open, readSaved));
      const own = media.filter(record => record.workspaceUuid === uuid && !record.deleted);
      const renders = own
        .filter(record => record.kind === 'derived')
        .reduce((sum, record) => sum + (record.blob?.size ?? 0), 0);
      const files = own
        .filter(record => record.kind === 'audio' || record.kind === 'video')
        .map(record => ({
          id: record.id,
          kind: record.kind,
          name: record.metadata?.name || record.metadata?.filename || record.id,
          size: record.blob?.size ?? 0,
          clips: record.kind === 'audio' ? (clips.get(record.id) ?? 0) : 0
        }))
        .sort((a, b) => b.size - a.size);
      const caches = renders + (peakBytes.get(uuid) ?? 0) + (thumbBytes.get(uuid) ?? 0);

      return {
        uuid,
        title: title || LABEL.UNTITLED,
        isOpen: uuid === open.uuid,
        files,
        caches,
        total: caches + files.reduce((sum, file) => sum + file.size, 0)
      };
    })
  );

  return result.sort((a, b) => b.total - a.total);
}

/**
 * Library audio that no clip plays, in every project
 * @param {ProjectUsage[]} projects
 * @returns {{ uuid: string, file: StoredFile }[]}
 */
export const unusedAudio = projects =>
  projects.flatMap(({ uuid, files }) =>
    files.filter(file => file.kind === 'audio' && file.clips === 0).map(file => ({ uuid, file }))
  );

/**
 * Drop what every project makes again on its own: renders not playing now, waveforms and
 * video thumbnails
 * @param {OpenProject} open
 */
export async function clearCaches(open) {
  await dropRendersNotPlaying(open.uuid, open.project);
  await clearWaveforms();
  await clearThumbnails();
}

/**
 * Drop one project's caches. The open project keeps the renders it plays now; a closed one
 * makes them again when it opens.
 * @param {string} uuid
 * @param {OpenProject} open
 */
export async function clearProjectCaches(uuid, open) {
  if (uuid === open.uuid) {
    await dropUnusedRenders(uuid, open.project);
  } else {
    for (const record of await LocalMedia.list(uuid)) {
      if (record.kind !== 'derived') continue;
      await db().delete(STORES.LOCAL_MEDIA, record.key);
    }
  }

  // Stored copies only, as clearWaveforms does: what the open project drew stays in memory
  for (const store of [STORES.WAVEFORM_PEAKS, STORES.VIDEO_THUMBS]) {
    for (const record of await db().getByIndex(store, 'workspaceUuid', uuid)) {
      await db().delete(store, record.key);
    }
  }
}

/**
 * Delete a file of a project. A video leaves its project without a video.
 * @param {string} uuid
 * @param {StoredFile} file
 */
export async function deleteFile(uuid, file) {
  if (file.kind === 'video') {
    await IndexedDB.saveWorkspace(uuid, { videoInfo: null });
  }

  await LocalMedia.remove(uuid, file.id);
}
