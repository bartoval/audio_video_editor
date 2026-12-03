/** Header actions factory - undo, redo, save, preview buttons */
import { createElement } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { icon, setIcon } from '../../../ui';

const ICON_SAVE = 'save';
const ICON_PREVIEW = 'play-circle';

export function createHeaderActions($parent) {
  let handlers = {};
  let currentState = {
    isSaving: false,
    isExporting: false,
    hasTracks: false,
    hasBackup: false,
    canUndo: false,
    canRedo: false
  };

  // On narrow windows the buttons show only their icon (header.css)
  const $el = createElement('div', {
    className: 'split',
    html: `
      <button class="button button--icon" data-action="undo" data-tooltip="${LABEL.UNDO} (Ctrl+Z)" aria-label="${LABEL.UNDO}" disabled>
        ${icon('arrow-counterclockwise')}
      </button>
      <button class="button button--icon" data-action="redo" data-tooltip="${LABEL.REDO} (Ctrl+Shift+Z)" aria-label="${LABEL.REDO}" disabled>
        ${icon('arrow-clockwise')}
      </button>
      <span class="header-divider" aria-hidden="true"></span>
      <button class="button" data-action="save" data-tooltip="${LABEL.SAVE}">
        ${icon(ICON_SAVE)}<span class="header-label">${LABEL.SAVE}</span>
      </button>
      <button class="button button--primary" data-action="preview" data-tooltip="${LABEL.PREVIEW}">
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
  const $previewIcon = $previewBtn.querySelector('i');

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

  $el.addEventListener('click', handleClick);

  return {
    el: $el,

    bind(newHandlers) {
      handlers = newHandlers;
    },

    setState(state) {
      currentState = { ...currentState, ...state };

      const { isSaving, isExporting, hasTracks, hasBackup, canUndo, canRedo } = currentState;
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
      $el.remove();
    }
  };
}
