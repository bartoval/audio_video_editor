// @ts-check

/** API - projects on this device */
import { getUuid } from './workspace';
import IndexedDB from './local/IndexedDB';
import * as LocalMedia from './local/LocalMedia';
import { hasSavedState, savedState } from './local/savedState';
import { createProject as emptyProject } from '../project/model';
import { migrateProject } from '../project/migrate';
import { dropUnusedRenders } from './local/Renders';
import { LABEL } from '../config/constants';

const workspaceState = record => {
  if (!record) return {};

  const {
    uuid: _uuid,
    title: _title,
    updatedAt: _updatedAt,
    videoInfo: _videoInfo,
    ...state
  } = record;

  return state;
};

const hasLocalState = hasSavedState;

/** The project as last saved on this device, or null when it has none */
export const savedProject = async (uuid = getUuid()) => {
  const record = await IndexedDB.getWorkspace(uuid);
  return hasLocalState(record) ? workspaceState(record) : null;
};

/**
 * The saved project to open, and whether it has a video; renders it does not use are dropped
 * first, before any edit makes new ones
 */
export const load = async () => {
  const uuid = getUuid();
  const record = await IndexedDB.getWorkspace(uuid);
  if (!hasLocalState(record)) throw new Error(LABEL.PROJECT_MISSING);
  const saved = workspaceState(record);
  await dropUnusedRenders(uuid, migrateProject(saved).project).catch(error =>
    console.warn('[api] Could not drop unused renders:', error?.message)
  );
  return { ...saved, hasVideo: Boolean(record.videoInfo) };
};

/**
 * Save the project document; its video file is kept apart (videoInfo, LocalMedia.importVideo)
 * @param {object} projectDocument
 */
export const backup = async projectDocument => {
  await IndexedDB.saveWorkspace(getUuid(), savedState({ project: projectDocument }));
  return { success: true };
};

export const deleteAudioLibraryItem = async id => {
  await LocalMedia.remove(getUuid(), id);
  return { status: 'deleted' };
};

export const getAudioList = () => LocalMedia.library();

/** @typedef {'music' | 'production' | 'video'} ProjectKind - what the project is for; it decides the layout */

/**
 * A project made before it had a kind is for video when it has one
 * @param {Record<string, any>} record
 * @returns {ProjectKind}
 */
const kindOf = record => record.kind ?? (record.videoInfo ? 'video' : 'music');

export const getProjects = async () => {
  const projects = (await IndexedDB.getAllWorkspaces()).filter(record => !('data' in record));
  return projects.map(record => ({
    uuid: record.uuid,
    title: record.title || LABEL.UNTITLED,
    kind: kindOf(record),
    hasLocalState: hasLocalState(record)
  }));
};

/**
 * @param {string} title
 * @param {ProjectKind} kind
 */
export const createProject = async (title, kind) => {
  const uuid = crypto.randomUUID();
  // A new project starts with an empty project document (ADR 008)
  await IndexedDB.saveWorkspace(uuid, {
    title,
    kind,
    ...savedState({ project: emptyProject() })
  });
  return { success: true, uuid };
};

export const deleteProject = async uuid => {
  for (const record of await LocalMedia.list(uuid)) await LocalMedia.remove(uuid, record.id);
  await IndexedDB.deleteWorkspace(uuid);
  return { success: true };
};
