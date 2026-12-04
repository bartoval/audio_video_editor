/** StatusBar view factory - passive DOM rendering */
import { createElement, escapeHtml, formatBytes } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { createStorageDetails } from './createStorageDetails';
import { createPopover, icon } from '../../../ui';

/** What the footer says for each WebGPU state, and the detail in its popover */
const GPU_STATES = {
  on: { text: LABEL.GPU_ON, detail: LABEL.GPU_WEBGPU_ON },
  software: { text: LABEL.GPU_SOFTWARE, detail: LABEL.GPU_WEBGPU_SOFTWARE },
  disabled: { text: LABEL.GPU_DISABLED, detail: LABEL.GPU_WEBGPU_DISABLED },
  unsupported: { text: LABEL.GPU_UNSUPPORTED, detail: LABEL.GPU_WEBGPU_UNSUPPORTED }
};

/** Free space below this share of the quota is running out */
const LOW_SPACE = 0.1;

/**
 * @param {HTMLElement} $parent
 * @param {{ showAgent?: boolean }} [options] - showAgent: the switch that lets an agent in
 */
export function createStatusBarView($parent, { showAgent = false } = {}) {
  let $agentCheckbox = null;
  let $agentLabel = null;

  let handlers = {};

  const $el = createElement('div', {
    className: 'studio-statusbar',
    html: `
      <div class="statusbar-left">
        ${
          showAgent
            ? `<label class="statusbar-toggle" data-tooltip="${LABEL.AGENT_HINT}">
                <input type="checkbox" class="switch" data-ref="agent-toggle">
                <span data-ref="agent-label">${LABEL.AGENT}</span>
              </label>`
            : ''
        }
      </div>
      <div class="statusbar-right">
        <span class="migration-status" data-ref="migration" hidden>
          ${icon('exclamation-triangle', { attrs: { 'data-ref': 'migration-warning' } })}
          <progress class="progress progress--sm" data-ref="migration-progress" max="1"></progress>
          <span data-ref="migration-text"></span>
        </span>
        <button type="button" class="statusbar-button gpu-status" data-ref="gpu" hidden>
          <span data-ref="gpu-icon"></span>
          <span data-ref="gpu-text"></span>
        </button>
        <button type="button" class="statusbar-button storage-status" data-ref="storage" hidden>
          ${icon('exclamation-triangle', { attrs: { 'data-ref': 'storage-warning' } })}
          <span data-ref="storage-text"></span>
        </button>
      </div>
    `,
    parent: $parent
  });

  $agentCheckbox = $el.querySelector('[data-ref="agent-toggle"]');
  $agentLabel = $el.querySelector('[data-ref="agent-label"]');

  const $migration = $el.querySelector('[data-ref="migration"]');
  const $migrationWarning = $el.querySelector('[data-ref="migration-warning"]');
  const $migrationProgress = $el.querySelector('[data-ref="migration-progress"]');
  const $migrationText = $el.querySelector('[data-ref="migration-text"]');
  const $storage = $el.querySelector('[data-ref="storage"]');
  const $storageWarning = $el.querySelector('[data-ref="storage-warning"]');
  const $storageText = $el.querySelector('[data-ref="storage-text"]');
  const $gpu = $el.querySelector('[data-ref="gpu"]');
  const $gpuIcon = $el.querySelector('[data-ref="gpu-icon"]');
  const $gpuText = $el.querySelector('[data-ref="gpu-text"]');

  // Details on hover, as status bars do; a click keeps them open
  // The popover closes first: the cleanup and the manager are dialogs of their own
  const storageDetails = createStorageDetails({
    onCleanup: () => {
      storagePopover.close();
      handlers.onStorageCleanup?.();
    },
    onManage: () => {
      storagePopover.close();
      handlers.onStorageManage?.();
    }
  });
  const storagePopover = createPopover({
    anchor: $storage,
    label: LABEL.STORAGE_DETAILS,
    className: 'statusbar-popover',
    hover: true,
    onOpen: () => handlers.onStorageDetails?.()
  });
  storagePopover.el.append(storageDetails.el);
  const gpuPopover = createPopover({
    anchor: $gpu,
    label: LABEL.GPU_DETAILS,
    className: 'statusbar-popover',
    hover: true
  });

  const handleAgentChange = event => {
    handlers.onAgentToggle?.(event.target.checked);
  };

  $agentCheckbox?.addEventListener('change', handleAgentChange);

  /** @param {import('../../../services/GpuStatus').GpuStatus | null} gpu */
  /**
   * Audio moving to its new storage (ADR 016): how far, while it runs; what was left as it was,
   * after
   * @param {import('../../../services/local/MediaMigration').MigrationState} migration
   */
  const renderMigration = ({ done, total, failed, diskFull, running }) => {
    const problem = diskFull || failed.length > 0;
    $migration.hidden = !(running && total > 0) && !problem;
    $migrationWarning.hidden = !problem;
    $migrationProgress.hidden = !running;
    $migrationProgress.value = total ? done / total : 0;
    if (diskFull) {
      $migrationText.textContent = LABEL.MIGRATION_DISK_FULL;
      $migration.dataset.tooltip = LABEL.MIGRATION_DISK_FULL_HINT;
    } else if (!running && failed.length) {
      $migrationText.textContent = LABEL.MIGRATION_FAILED(failed.length);
      $migration.dataset.tooltip = failed
        .map(({ name, message }) => `${name}: ${message}`)
        .join('\n');
    } else {
      $migrationText.textContent = LABEL.MIGRATION_PROGRESS(done, total);
      delete $migration.dataset.tooltip;
    }
  };

  const renderGpu = gpu => {
    $gpu.hidden = !gpu;
    if (!gpu) return;

    const { text, detail } = GPU_STATES[gpu.webgpu];
    // Information, not a warning: a GPU off matters only for stems, which say so when asked
    $gpuIcon.innerHTML = icon(gpu.webgpu === 'on' ? 'check-circle' : 'info-circle');
    $gpuText.textContent = text;
    const decode =
      { hardware: LABEL.GPU_DECODE_HARDWARE, software: LABEL.GPU_DECODE_SOFTWARE }[
        gpu.videoDecode
      ] ?? '';
    gpuPopover.el.innerHTML = `
      <h3 class="statusbar-popover__title">${LABEL.GPU_DETAILS}</h3>
      <p>${escapeHtml(gpu.adapter ? `${detail}: ${gpu.adapter}.` : `${detail}.`)}</p>
      ${gpu.webgpu === 'on' ? '' : `<p>${LABEL.GPU_STEMS}</p>`}
      ${decode ? `<p>${decode}</p>` : ''}
    `;
    gpuPopover.position();
  };

  return {
    el: $el,

    bind(newHandlers) {
      handlers = newHandlers;
    },

    setState(state) {
      if (state.agent !== undefined && $agentCheckbox) {
        $agentCheckbox.checked = state.agent !== 'off';
        $agentLabel.textContent =
          state.agent === 'connected'
            ? LABEL.AGENT_CONNECTED
            : state.agent === 'connecting'
              ? LABEL.AGENT_CONNECTING
              : LABEL.AGENT;
      }

      if (state.storage !== undefined) {
        const storage = state.storage;
        $storage.hidden = !storage;
        if (storage) {
          const used = formatBytes(storage.usage) || '0 B';
          // The quota is the most the browser lets this app use: what is left of it is free
          $storageText.textContent = storage.quota
            ? `${formatBytes(Math.max(0, storage.quota - storage.usage)) || '0 B'} ${LABEL.STORAGE_FREE}`
            : `${used} ${LABEL.STORAGE_USED}`;
          // A warning only when space is running out; the details tell the rest
          const low =
            storage.quota > 0 && storage.quota - storage.usage < storage.quota * LOW_SPACE;
          $storageWarning.hidden = !low;
          $storage.classList.toggle('is-low', low);
        }
      }

      if (state.storageDetails !== undefined) {
        storageDetails.setState(state.storageDetails);
        storagePopover.position();
      }

      if (state.gpu !== undefined) {
        renderGpu(state.gpu);
      }

      if (state.migration !== undefined) {
        renderMigration(state.migration);
      }
    },

    destroy() {
      $agentCheckbox?.removeEventListener('change', handleAgentChange);
      storagePopover.destroy();
      gpuPopover.destroy();
      $el.remove();
    }
  };
}
