// @ts-check
/** Storage presenter - frees space on this device: a quick cleanup, or project by project */
import * as api from '../../services/api';
import * as StorageUsage from '../../services/local/StorageUsage';
import * as EventService from '../../services/EventService';
import { getUuid } from '../../services/workspace';
import { project } from '../../project';
import { uiStore } from '../../store';
import { signal } from '../../lib/signal';
import { formatBytes } from '../../lib';
import { EVENT, LABEL, NOTIFY_TYPE } from '../../config/constants';
import { ConfirmModal, Modal } from '../core';
import { createStorageManagerView } from './view/createStorageManagerView';
import { createCleanupView } from './view/createCleanupView';

/**
 * @typedef {import('../../services/local/StorageUsage').ProjectUsage} ProjectUsage
 * @typedef {import('../../services/local/StorageUsage').StoredFile} StoredFile
 */

/** The open project as it is now, unsaved changes included */
const openProject = () => ({ uuid: getUuid(), project: project.getProject() });

const measure = () => StorageUsage.usage(openProject(), api.savedProject);

/** @param {ProjectUsage[]} projects */
const totalOf = projects => projects.reduce((sum, item) => sum + item.total, 0);

export default class StoragePresenter {
  /** @type {() => void} */
  #onChange;

  /** @param {{ onChange?: () => void }} [options] - onChange: after space was freed */
  constructor({ onChange = () => {} } = {}) {
    this.#onChange = onChange;
  }

  /** Each project with its files: delete what is not needed */
  openManager() {
    /** @type {import('../../lib/signal').Signal<ProjectUsage[] | null>} */
    const projects = signal(null);
    const busy = signal(false);
    const modal = new Modal({ title: LABEL.STORAGE_DETAILS, size: 'lg', showFooter: false });

    const refresh = async () => projects.set(await measure());

    /** @param {() => Promise<unknown>} work */
    const run = async work => {
      busy.set(true);
      try {
        await work();
      } catch (error) {
        uiStore.actions.pushToast({
          type: NOTIFY_TYPE.ERROR,
          msg: error?.message ?? String(error)
        });
      } finally {
        await refresh();
        busy.set(false);
        this.#onChange();
      }
    };

    const view = createStorageManagerView(
      { projects, busy },
      {
        onClearCaches: uuid => run(() => StorageUsage.clearProjectCaches(uuid, openProject())),
        onDeleteFile: async (uuid, file) => {
          const confirmed = await ConfirmModal.show({
            title: LABEL.STORAGE_DELETE_FILE,
            message: LABEL.STORAGE_DELETE_FILE_PROMPT.replace('{name}', file.name),
            danger: true
          });
          if (confirmed) run(() => this.#deleteFiles([{ uuid, file }]));
        },
        onDeleteProject: async uuid => {
          const title = projects.peek()?.find(item => item.uuid === uuid)?.title ?? '';
          const confirmed = await ConfirmModal.show({
            title: LABEL.STORAGE_DELETE_PROJECT,
            message: `${LABEL.DELETE_PROJECT_PROMPT.replace('{title}', title)} ${LABEL.DELETE_PROJECT_WARNING}`,
            danger: true
          });
          if (!confirmed) return;

          run(async () => {
            await api.deleteProject(uuid);
            EventService.emitLocal(EVENT.PROJECTS_CHANGED);
          });
        }
      }
    );

    modal.getBody().replaceChildren(view.el);
    modal.show({
      showFooter: false,
      preserveBody: true,
      onCancel: () => {
        view.destroy();
        modal.destroy();
      }
    });
    refresh();
  }

  /** Clear what is made again on its own, and the audio no clip uses if the user says so */
  async cleanup() {
    const before = await measure();
    const unused = StorageUsage.unusedAudio(before);
    const view = createCleanupView({
      caches: before.reduce((sum, item) => sum + item.caches, 0),
      unused: unused.map(({ file }) => file)
    });
    const modal = new Modal({ title: LABEL.STORAGE_CLEANUP_TITLE });
    const close = () => {
      modal.hide();
      modal.destroy();
    };

    modal.getBody().replaceChildren(view.el);
    modal.show({
      preserveBody: true,
      confirmText: LABEL.STORAGE_CLEANUP_CONFIRM,
      onCancel: () => modal.destroy(),
      onConfirm: async () => {
        const includesAudio = view.includesAudio();
        close();
        try {
          await StorageUsage.clearCaches(openProject());
          if (includesAudio) await this.#deleteFiles(unused);

          const freed = Math.max(0, totalOf(before) - totalOf(await measure()));
          uiStore.actions.pushToast({
            type: NOTIFY_TYPE.SUCCESS,
            msg: `${LABEL.STORAGE_FREED} ${formatBytes(freed) || '0 B'}`
          });
        } catch (error) {
          uiStore.actions.pushToast({
            type: NOTIFY_TYPE.ERROR,
            msg: error?.message ?? String(error)
          });
        } finally {
          this.#onChange();
        }
      }
    });
  }

  /**
   * Delete files; the library of the open project shows the change
   * @param {{ uuid: string, file: StoredFile }[]} files
   */
  async #deleteFiles(files) {
    for (const { uuid, file } of files) {
      await StorageUsage.deleteFile(uuid, file);
    }

    if (files.some(({ uuid }) => uuid === getUuid())) {
      EventService.emitLocal(EVENT.LIBRARY_CHANGED);
    }
  }
}
