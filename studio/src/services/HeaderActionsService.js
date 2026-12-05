/**
 * HeaderActionsService - Persistence and exports for header actions
 *
 * Handles workspace persistence and export:
 * - save: persist current state on this device
 * - preview: export on this device (the video with the mix as MP4, or the mix as WAV)
 */
import * as api from './api';
import { discardExport, exportProject } from './local/LocalExport';
import { project } from '../project';
import { MasterClock } from '../lib';

/** Readable message for toasts and dialogs: "The video file is not on this device.", not "Error: …" */
const errorMessage = error => (error instanceof Error ? error.message : String(error));

class HeaderActionsService {
  /** The export under way: closing its preview stops it */
  /** @type {AbortController | null} */
  #exporting = null;

  async save() {
    try {
      // The document and its revision read together: changes made while it is written stay
      // unsaved
      const revision = project.revision();
      const result = await api.backup(project.getProject());

      if (result.success) {
        project.markSaved(revision);
      }

      return result;
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  }

  /** Export on this device; `cancelled` when its preview was closed before it ended */
  async preview() {
    const controller = new AbortController();
    this.#exporting = controller;

    try {
      const current = project.getProject();
      const result = await exportProject({
        project: current,
        // The timeline's length is the clock's
        duration: MasterClock.getDuration(),
        withVideo: Boolean(current.video),
        signal: controller.signal
      });

      return { success: true, ...result };
    } catch (error) {
      if (controller.signal.aborted) {
        return { success: false, cancelled: true };
      }

      console.error('[HeaderActionsService] Export error:', error);

      return { success: false, error: errorMessage(error) };
    } finally {
      if (this.#exporting === controller) {
        this.#exporting = null;
      }
    }
  }

  /** The preview closed: an export under way stops, and its file is no longer needed */
  closePreview() {
    this.#exporting?.abort();

    return discardExport().catch(error => console.warn('[HeaderActionsService]', error));
  }
}

export default new HeaderActionsService();
