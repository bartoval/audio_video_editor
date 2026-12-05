/** Header actions factory - the Advanced switch (Production only), undo, redo, save, preview */
import { createElement, formatShortcut } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { icon, setIcon } from '../../../ui';

const ICON_SAVE = 'save';
const ICON_PREVIEW = 'play-circle';

/**
 * @param {HTMLElement} $parent
 * @param {{ showAdvanced?: boolean }} [options] - showAdvanced: the project has the switch
 */
export function createHeaderActions($parent, { showAdvanced = false } = {}) {
  let handlers = {};
  let currentState = {
    isSaving: false,
    isExporting: false,
    hasTracks: false,
    hasBackup: false,
    canUndo: false,
    canRedo: false,
    isDirty: false
  };

  const saveHint = `${LABEL.SAVE} · ${formatShortcut('Mod', 'S')}`;

  // On narrow windows the buttons show only their icon (header.css)
  const $el = createElement('div', {
    className: 'split',
    html: `
      ${
        showAdvanced
          ? `<label class="header-toggle" data-tooltip="${LABEL.ADVANCED_HINT}">
              <input type="checkbox" class="switch" data-ref="advanced">
              <span>${LABEL.ADVANCED}</span>
            </label>
            <span class="header-divider" aria-hidden="true"></span>`
          : ''
      }
      <button class="button button--icon" data-action="undo" data-tooltip="${LABEL.UNDO} · ${formatShortcut('Mod', 'Z')}" aria-label="${LABEL.UNDO}" disabled>
        ${icon('arrow-counterclockwise')}
      </button>
      <button class="button button--icon" data-action="redo" data-tooltip="${LABEL.REDO} · ${formatShortcut('Mod', 'Shift', 'Z')}" aria-label="${LABEL.REDO}" disabled>
        ${icon('arrow-clockwise')}
      </button>
      <span class="header-divider" aria-hidden="true"></span>
      <button class="button header-save" data-action="save" data-tooltip="${saveHint}">
        ${icon(ICON_SAVE)}<span class="header-label">${LABEL.SAVE}</span>
        <span class="dot header-save__unsaved" data-ref="unsaved" role="img" aria-label="${LABEL.UNSAVED_CHANGES}" hidden></span>
      </button>
      <button class="button button--primary" data-action="preview" data-tooltip="${LABEL.PREVIEW_HINT(formatShortcut('Mod', 'E'))}">
        ${icon(ICON_PREVIEW)}<span class="header-label">${LABEL.PREVIEW}</span>
      </button>
    `,
    parent: $parent
  });

  const $undoBtn = $el.querySelector('[data-action="undo"]');
  const $redoBtn = $el.querySelector('[data-action="redo"]');
  const $saveBtn = $el.querySelector('[data-action="save"]');
  const $previewBtn = $el.querySelector('[data-action="preview"]');
  const $saveIcon = $saveBtn.querySelector('i');
  const $unsaved = /** @type {HTMLElement} */ ($saveBtn.querySelector('[data-ref="unsaved"]'));
  const $previewIcon = $previewBtn.querySelector('i');
  const $advanced = /** @type {HTMLInputElement | null} */ (
    $el.querySelector('[data-ref="advanced"]')
  );

  const setButtonState = ($btn, $icon, disabled, loading, normalIcon) => {
    $btn.disabled = disabled;
    if (loading) {
      setIcon($icon, 'arrow-repeat', { className: 'spin' });
    } else {
      setIcon($icon, normalIcon);
    }
  };

  const handleClick = event => {
    const $btn = event.target.closest('[data-action]');

    if (!$btn || $btn.disabled) {
      return;
    }

    event.preventDefault();

    const { action } = $btn.dataset;

    if (action === 'undo') {
      handlers.onUndo?.();
    } else if (action === 'redo') {
      handlers.onRedo?.();
    } else if (action === 'save') {
      handlers.onSave?.();
    } else if (action === 'preview') {
      handlers.onPreview?.();
    }
  };

  const handleAdvancedChange = () => handlers.onAdvancedToggle?.($advanced.checked);

  $el.addEventListener('click', handleClick);
  $advanced?.addEventListener('change', handleAdvancedChange);

  return {
    el: $el,

    bind(newHandlers) {
      handlers = newHandlers;
    },

    setState(state) {
      if (state.advanced !== undefined && $advanced) $advanced.checked = state.advanced;
      currentState = { ...currentState, ...state };

      const { isSaving, isExporting, hasTracks, hasBackup, canUndo, canRedo, isDirty } =
        currentState;
      // Changes not saved yet: a dot on Save's corner, so the header keeps its width
      $unsaved.hidden = !isDirty;
      $saveBtn.dataset.tooltip = isDirty ? `${saveHint} · ${LABEL.UNSAVED_CHANGES}` : saveHint;
      const isBusy = isSaving || isExporting;
      $undoBtn.disabled = isBusy || !canUndo;
      $redoBtn.disabled = isBusy || !canRedo;

      // Save/Preview: enabled if tracks exist and not busy; Save also empties a saved project
      setButtonState(
        $saveBtn,
        $saveIcon,
        isBusy || (!hasTracks && !hasBackup),
        isSaving,
        ICON_SAVE
      );
      setButtonState($previewBtn, $previewIcon, isBusy || !hasTracks, isExporting, ICON_PREVIEW);
    },

    destroy() {
      $el.removeEventListener('click', handleClick);
      $advanced?.removeEventListener('change', handleAdvancedChange);
      $el.remove();
    }
  };
}
