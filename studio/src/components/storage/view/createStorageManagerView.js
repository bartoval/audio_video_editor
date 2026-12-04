// @ts-check
/** Storage manager view - each project with its files and caches, and what can be deleted */
import { createElement, escapeHtml, formatBytes } from '../../../lib';
import { effect } from '../../../lib/signal';
import { LABEL } from '../../../config/constants';
import { icon } from '../../../ui';

/**
 * @typedef {import('../../../services/local/StorageUsage').ProjectUsage} ProjectUsage
 * @typedef {import('../../../services/local/StorageUsage').StoredFile} StoredFile
 *
 * @typedef {Object} StorageManagerState
 * @property {import('../../../lib/signal').ReadonlySignal<ProjectUsage[] | null>} projects -
 *   null while measuring
 * @property {import('../../../lib/signal').ReadonlySignal<boolean>} busy - a deletion is running
 *
 * @typedef {Object} StorageManagerCallbacks
 * @property {(uuid: string) => void} onClearCaches
 * @property {(uuid: string, file: StoredFile) => void} onDeleteFile
 * @property {(uuid: string) => void} onDeleteProject
 */

const bytes = (/** @type {number} */ size) => formatBytes(size) || '0 B';

/** @param {StoredFile} file */
const fileStatus = file => {
  if (file.kind === 'video') return LABEL.STORAGE_VIDEO_FILE;
  if (!file.clips) return LABEL.STORAGE_UNUSED;

  return `${LABEL.STORAGE_USED_BY} ${file.clips} ${file.clips === 1 ? LABEL.STORAGE_CLIP : LABEL.STORAGE_CLIPS}`;
};

/**
 * Where a file is deleted when it is not here, or '' when it can be deleted here: audio that
 * clips play goes with its clips, from the library (undoable); the open video, from its menu
 * @param {ProjectUsage} project
 * @param {StoredFile} file
 */
const deletedElsewhere = (project, file) => {
  if (file.clips)
    return project.isOpen ? LABEL.STORAGE_IN_USE_HINT : LABEL.STORAGE_IN_USE_CLOSED_HINT;
  if (file.kind === 'video' && project.isOpen) return LABEL.STORAGE_VIDEO_HINT;

  return '';
};

/**
 * @param {ProjectUsage} project
 * @param {StoredFile} file
 */
const fileRow = (project, file) => {
  const elsewhere = deletedElsewhere(project, file);
  const name = escapeHtml(file.name);
  const status = elsewhere ? `${fileStatus(file)} · ${elsewhere}` : fileStatus(file);

  return `
    <li class="storage-file">
      ${icon(file.kind === 'video' ? 'camera-video' : 'file-earmark-music', { className: 'storage-file__icon' })}
      <span class="storage-file__text">
        <span class="storage-file__name" data-tooltip="${name}">${name}</span>
        <small class="storage-file__status">${status}</small>
      </span>
      <span class="storage-file__size">${bytes(file.size)}</span>
      ${
        elsewhere
          ? '<span class="storage-file__action"></span>'
          : `<button type="button" class="button button--danger-quiet button--icon button--sm storage-file__action"
              data-action="delete-file" data-id="${escapeHtml(file.id)}"
              aria-label="${LABEL.STORAGE_DELETE_FILE}: ${name}" data-tooltip="${LABEL.STORAGE_DELETE_FILE}">
              ${icon('trash')}
            </button>`
      }
    </li>`;
};

/** @param {ProjectUsage} project */
const projectItem = project => `
  <li>
    <details class="storage-project" data-uuid="${escapeHtml(project.uuid)}">
      <summary class="storage-project__summary">
        <span class="storage-project__title">${escapeHtml(project.title)}</span>
        ${project.isOpen ? `<span class="storage-project__badge">${LABEL.STORAGE_OPEN}</span>` : ''}
        <span class="storage-project__size">${bytes(project.total)}</span>
      </summary>
      <div class="storage-project__body">
        <ul class="storage-files">
          ${project.files.map(file => fileRow(project, file)).join('')}
          <li class="storage-file">
            ${icon('hourglass-split', { className: 'storage-file__icon' })}
            <span class="storage-file__text">
              <span class="storage-file__name">${LABEL.STORAGE_CACHES}</span>
              <small class="storage-file__status">${LABEL.STORAGE_CACHES_HINT}</small>
            </span>
            <span class="storage-file__size">${bytes(project.caches)}</span>
            <button type="button" class="button button--ghost button--sm storage-file__action"
              data-action="clear-caches" ${project.caches ? '' : 'disabled'}>${LABEL.STORAGE_CLEAR_CACHES}</button>
          </li>
        </ul>
        <div class="storage-project__actions">
          ${
            project.isOpen
              ? `<small class="storage-project__hint">${LABEL.STORAGE_DELETE_OPEN_HINT}</small>`
              : `<button type="button" class="button button--danger-quiet button--sm" data-action="delete-project">
                  ${icon('trash')} ${LABEL.STORAGE_DELETE_PROJECT}
                </button>`
          }
        </div>
      </div>
    </details>
  </li>`;

/**
 * @param {StorageManagerState} state
 * @param {StorageManagerCallbacks} callbacks
 */
export function createStorageManagerView({ projects, busy }, callbacks) {
  const el = createElement('div', {
    className: 'storage-manager',
    html: `<p class="storage-manager__status" data-ref="status"></p><ul class="storage-manager__projects" data-ref="list"></ul>`
  });
  const $status = /** @type {HTMLElement} */ (el.querySelector('[data-ref="status"]'));
  const $list = /** @type {HTMLElement} */ (el.querySelector('[data-ref="list"]'));
  /** Projects the user opened: they stay open when the list is drawn again */
  const expanded = new Set();
  /** @type {ProjectUsage[]} */
  let shown = [];

  const disposeList = effect(() => {
    const list = projects.get();
    shown = list ?? [];
    $status.hidden = Boolean(list?.length);
    $status.textContent = list ? LABEL.STORAGE_NOTHING : LABEL.STORAGE_MEASURING;
    if (!list) return;

    // The open project starts unfolded: its files are the ones in front of the user
    if (!expanded.size) {
      list.filter(project => project.isOpen).forEach(project => expanded.add(project.uuid));
    }
    $list.innerHTML = list.map(projectItem).join('');
    $list.querySelectorAll('details').forEach($details => {
      $details.open = expanded.has($details.dataset.uuid);
    });
  });

  // While a deletion runs nothing else can be clicked
  const disposeBusy = effect(() => {
    const isBusy = busy.get();
    $list.inert = isBusy;
    el.setAttribute('aria-busy', String(isBusy));
  });

  /** @param {Event} event */
  const handleToggle = event => {
    const $details = /** @type {HTMLDetailsElement} */ (event.target);
    if ($details.open) expanded.add($details.dataset.uuid);
    else expanded.delete($details.dataset.uuid);
  };

  /** @param {MouseEvent} event */
  const handleClick = event => {
    const $button = /** @type {HTMLElement} */ (event.target).closest('button[data-action]');
    if (!($button instanceof HTMLButtonElement) || $button.disabled) return;

    const uuid = $button.closest('details')?.dataset.uuid;
    const project = shown.find(item => item.uuid === uuid);
    if (!project) return;

    const { action, id } = $button.dataset;
    if (action === 'clear-caches') callbacks.onClearCaches(project.uuid);
    if (action === 'delete-project') callbacks.onDeleteProject(project.uuid);
    if (action === 'delete-file') {
      const file = project.files.find(item => item.id === id);
      if (file) callbacks.onDeleteFile(project.uuid, file);
    }
  };

  // toggle does not bubble: listen in the capture phase
  el.addEventListener('toggle', handleToggle, true);
  el.addEventListener('click', handleClick);

  return {
    el,
    destroy() {
      disposeList();
      disposeBusy();
      el.removeEventListener('toggle', handleToggle, true);
      el.removeEventListener('click', handleClick);
      el.remove();
    }
  };
}
