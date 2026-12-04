import playbackStore from './playbackStore';
import uiStore from './uiStore';
import IndexedDB from '../services/local/IndexedDB';
import { getUuid } from '../services/workspace';

export { playbackStore, uiStore };

/**
 * Delete what older versions kept of the open project beside it: a copy of the
 * timeline and of the workspace store. The project store (ADR 008) replaced both.
 * Call this once on app bootstrap after IndexedDB is ready.
 */
export async function discardOldUiState() {
  const uuid = getUuid();

  for (const key of [`ui:${uuid}:timeline`, `ui:${uuid}:workspace`]) {
    try {
      await IndexedDB.getInstance().delete('workspaces', key);
    } catch {
      // Nothing to clean up
    }
  }
}
