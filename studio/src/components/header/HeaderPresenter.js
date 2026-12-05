/** Header presenter - orchestrates header views and handles navigation */
import * as api from '../../services/api';
import HeaderActionsService from '../../services/HeaderActionsService';
import { getUuid } from '../../services/workspace';
import * as EventService from '../../services/EventService';
import * as ShortcutService from '../../services/ShortcutService';
import { NAV } from '../../config/routes';
import { EVENT, NOTIFY_TYPE, LABEL } from '../../config/constants';
import { escapeHtml } from '../../lib';
import { uiStore } from '../../store';
import { project as projectStore } from '../../project';
import Modal from '../core/Modal';
import PreviewModal from './PreviewModal';
import { openNewProject } from '../newProject';
import { createProjectSelector, createHeaderActions } from './view';

/** Changes that a reload would lose: the project's since its last Save (an Inspector draft not
 * applied is not the project's) */
const unsaved = () => projectStore.isDirty();

export default class HeaderPresenter {
  #projectSelector = null;
  #headerActions = null;
  #modal = null;
  #previewModal = null;
  #projects = [];
  #currentUuid = null;

  #isSaving = false;
  #isExporting = false;

  #pendingAction = null;
  #pendingDeleteUuid = null;
  #unsubscribeTimeline = null;
  #unsubscribeProjects = null;
  #unsubscribeAdvanced = null;
  #hasTracks = false;
  #canUndo = false;
  #canRedo = false;
  #isDirty = false;
  /** Leaving with changes not saved: the browser asks first (Save stays manual, ADR 008) */
  #confirmLeave = event => {
    if (unsaved()) event.preventDefault();
  };
  #hasBackup = false;

  /**
   * @param {HTMLElement} $parent
   * @param {{ advanced?: boolean }} [options] - advanced: the project has the Advanced switch
   */
  constructor($parent, { advanced = false } = {}) {
    this.#currentUuid = getUuid();
    this.#initViews($parent, advanced);
    this.#initModal();
    this.#subscribeEvents();
    this.#registerShortcuts();
    this.#loadProjects();
  }

  /**
   * Ctrl/⌘+S and Ctrl/⌘+E do what Save and Preview do, when they could be pressed; the keys are
   * the app's either way (the browser's Save page has nothing to save here)
   */
  #registerShortcuts() {
    const isBusy = () => this.#isSaving || this.#isExporting;
    ShortcutService.setActionHandler('save', () => {
      if (!isBusy() && (this.#hasTracks || this.#hasBackup)) this.#handleSave();
      return true;
    });
    ShortcutService.setActionHandler('preview', () => {
      if (!isBusy() && this.#hasTracks) this.#handlePreview();
      return true;
    });
  }

  #initViews($parent, advanced) {
    this.#projectSelector = createProjectSelector($parent);
    this.#projectSelector.bind({
      onSelect: uuid => this.#handleSelectProject(uuid),
      onAdd: () => this.#handleAddProject(),
      onDelete: uuid => this.#handleDeleteProject(uuid)
    });

    this.#headerActions = createHeaderActions($parent, { showAdvanced: advanced });
    this.#headerActions.bind({
      onAdvancedToggle: enabled => uiStore.actions.setAdvanced(enabled),
      // The same project history as Ctrl+Z / Ctrl+Shift+Z (ShortcutService)
      onUndo: () => projectStore.undo(),
      onRedo: () => projectStore.redo(),
      onSave: () => this.#handleSave(),
      onPreview: () => this.#handlePreview()
    });

    this.#syncUIState();
  }

  #initModal() {
    this.#modal = new Modal({
      onConfirm: () => this.#handleModalConfirm(),
      onCancel: () => {
        this.#pendingAction = null;
        this.#pendingDeleteUuid = null;
      }
    });

    this.#previewModal = new PreviewModal();
    this.#previewModal.setOnClose(() => {
      this.#isExporting = false;
      this.#syncUIState();
      HeaderActionsService.closePreview();
    });
  }

  #subscribeEvents() {
    const hasClips = current => Object.keys(current.clips).length > 0;

    const showAdvanced = ({ advanced }) => this.#headerActions?.setState({ advanced });
    this.#unsubscribeAdvanced = uiStore.subscribe(showAdvanced);
    showAdvanced(uiStore.getState());

    // A project deleted from the storage manager leaves the list
    this.#unsubscribeProjects = EventService.on(EVENT.PROJECTS_CHANGED, () => this.#loadProjects());

    this.#unsubscribeTimeline = projectStore.subscribe(current => {
      const hasTracks = hasClips(current);
      const canUndo = projectStore.canUndo();
      const canRedo = projectStore.canRedo();

      if (hasTracks !== this.#hasTracks || canUndo !== this.#canUndo || canRedo !== this.#canRedo) {
        this.#hasTracks = hasTracks;
        this.#canUndo = canUndo;
        this.#canRedo = canRedo;
        this.#syncUIState();
      }
      this.#followUnsaved();
    });
    window.addEventListener('beforeunload', this.#confirmLeave);

    // Initial state
    this.#hasTracks = hasClips(projectStore.getProject());
    this.#canUndo = projectStore.canUndo();
    this.#canRedo = projectStore.canRedo();
    this.#isDirty = unsaved();
  }

  /** Save shows whether anything is not saved: the project's changes or the Inspector's draft */
  #followUnsaved() {
    const isDirty = unsaved();
    if (isDirty === this.#isDirty) return;
    this.#isDirty = isDirty;
    this.#syncUIState();
  }

  async #loadProjects() {
    try {
      this.#projects = await api.getProjects();
    } catch {
      this.#projects = [];
    }

    // Check if backup exists for current workspace
    this.#checkBackupExists();
    this.#syncUIState();
  }

  /**
   * Whether the open project has a Save, as the list of projects says: reading the project
   * itself (api.load) would also drop renders that unsaved edits still use
   */
  #checkBackupExists() {
    const project = this.#projects.find(project => project.uuid === this.#currentUuid);
    this.#hasBackup = Boolean(project?.hasLocalState);
  }

  #handleSelectProject(uuid) {
    if (!this.#projects.find(project => project.uuid === uuid)?.hasLocalState) {
      return;
    }

    window.location.href = NAV.workspace(uuid);
  }

  /** A name and a kind (music or video): the new project opens with its layout */
  #handleAddProject() {
    openNewProject();
  }

  #handleDeleteProject(uuid) {
    const project = this.#projects.find(proj => proj.uuid === uuid);

    if (!project) {
      return;
    }

    this.#pendingAction = 'delete';
    this.#pendingDeleteUuid = uuid;
    this.#modal.show({
      title: LABEL.DELETE_PROJECT,
      body: `
        <p>${LABEL.DELETE_PROJECT_PROMPT.replace('{title}', escapeHtml(project.title))}</p>
        <p class="delete-workspace-warning">${LABEL.DELETE_PROJECT_WARNING}</p>
      `,
      confirmText: LABEL.DELETE,
      confirmVariant: 'danger'
    });
  }

  async #handleModalConfirm() {
    if (this.#pendingAction === 'delete') {
      await this.#deleteProject(this.#pendingDeleteUuid);
    }

    this.#pendingAction = null;
    this.#pendingDeleteUuid = null;
  }

  async #deleteProject(targetUuid) {
    if (!targetUuid) {
      return;
    }

    try {
      const result = await api.deleteProject(targetUuid);

      if (result.success) {
        this.#modal.hide();
        const remaining = this.#projects.filter(({ uuid }) => uuid !== targetUuid);

        if (targetUuid === this.#currentUuid) {
          window.location.href = remaining.length > 0 ? NAV.workspace(remaining[0].uuid) : NAV.home;
        } else {
          this.#projects = remaining;
          this.#syncUIState();
        }
      } else {
        this.#showError(result.error);
      }
    } catch (error) {
      this.#showError(String(error));
    }
  }

  async #handleSave() {
    if (this.#isSaving) {
      return;
    }

    this.#isSaving = true;
    this.#syncUIState();

    const result = await HeaderActionsService.save();

    this.#isSaving = false;

    if (result.success) {
      this.#hasBackup = true;
      this.#isDirty = unsaved();
      const project = this.#projects.find(project => project.uuid === this.#currentUuid);
      if (project) project.hasLocalState = true;
      uiStore.actions.pushToast({
        type: NOTIFY_TYPE.SUCCESS,
        msg: LABEL.SAVED
      });
    } else {
      this.#showError(result.error);
    }

    this.#syncUIState();
  }

  async #handlePreview() {
    if (this.#isExporting) {
      return;
    }

    this.#isExporting = true;
    this.#syncUIState();
    this.#previewModal.showLoading();

    const result = await HeaderActionsService.preview();

    this.#isExporting = false;
    this.#syncUIState();

    // Closed while it ran: it stopped, and the dialog is gone
    if (result.cancelled) {
      return;
    }

    if (!result.success) {
      this.#previewModal.showError(LABEL.EXPORT_FAILED, result.error);
    } else if (result.type === 'video') {
      this.#previewModal.showVideo(result.url, result.filename);
    } else {
      this.#previewModal.showAudio(result.url, result.filename);
    }
  }

  #syncUIState() {
    const isBusy = this.#isSaving || this.#isExporting;

    this.#projectSelector.setState({
      currentUuid: this.#currentUuid,
      projects: this.#projects,
      disabled: isBusy
    });

    this.#headerActions.setState({
      isSaving: this.#isSaving,
      isExporting: this.#isExporting,
      hasTracks: this.#hasTracks,
      hasBackup: this.#hasBackup,
      canUndo: this.#canUndo,
      canRedo: this.#canRedo,
      isDirty: this.#isDirty
    });
  }

  #showError(message) {
    uiStore.actions.pushToast({
      type: NOTIFY_TYPE.ERROR,
      msg: message
    });
  }

  destroy() {
    ShortcutService.clearActionHandler('save');
    ShortcutService.clearActionHandler('preview');
    window.removeEventListener('beforeunload', this.#confirmLeave);
    this.#unsubscribeTimeline?.();
    this.#unsubscribeProjects?.();
    this.#unsubscribeAdvanced?.();
    this.#projectSelector?.destroy();
    this.#headerActions?.destroy();
    this.#modal?.destroy();
    this.#previewModal?.destroy?.();

    this.#unsubscribeTimeline = null;
    this.#projectSelector = null;
    this.#headerActions = null;
    this.#modal = null;
    this.#previewModal = null;
  }
}
