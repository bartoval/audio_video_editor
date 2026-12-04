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
  async save() {
    try {
      const result = await api.backup(project.getProject());

      if (result.success) {
        project.markSaved();
      }

      return result;
    } catch (error) {
      return { success: false, error: errorMessage(error) };
    }
  }

  async preview() {
    try {
      const current = project.getProject();
      const result = await exportProject({
        project: current,
        // The timeline's length is the clock's
        duration: MasterClock.getDuration(),
        withVideo: Boolean(current.video)
      });

      return { success: true, ...result };
    } catch (error) {
      console.error('[HeaderActionsService] Export error:', error);

      return { success: false, error: errorMessage(error) };
    }
  }

  /** The preview closed: its file is no longer needed */
  closePreview() {
    return discardExport().catch(error => console.warn('[HeaderActionsService]', error));
  }
}

export default new HeaderActionsService();
