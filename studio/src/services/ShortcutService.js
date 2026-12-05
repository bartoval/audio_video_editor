/**
 * ShortcutService - Keyboard shortcut management
 */

import * as ToolMode from './ToolMode';
import * as CutService from './CutService';
import * as SuperZoomService from './SuperZoomService';
import PlaybackController from './PlaybackController';
import { MasterClock } from '../lib';
import { project } from '../project';
import { ELEMENT_ID } from '../config/ui';

const shortcuts = new Map();
const actionHandlers = new Map();
let isInitialized = false;

export const init = () => {
  if (isInitialized) {
    return;
  }

  registerDefaults();
  document.addEventListener('keydown', handleGlobalKeyDown, true);
  document.addEventListener('keydown', handleKeyDown);
  isInitialized = true;
};

export const destroy = () => {
  document.removeEventListener('keydown', handleGlobalKeyDown, true);
  document.removeEventListener('keydown', handleKeyDown);
  shortcuts.clear();
  actionHandlers.clear();
  isInitialized = false;
};

/**
 * @param {string} key
 * @param {(event: KeyboardEvent) => boolean | void} handler - true when it acted
 * @param {{ preventDefault?: boolean, stopPropagation?: boolean, repeat?: boolean, global?: boolean, inFields?: boolean }} [options]
 *   repeat: a key held down acts again (a continuous change, such as zoom); else one press, one
 *   action. inFields: it acts from a text field too, for keys a field has no use for (Save)
 */
export const register = (key, handler, options = {}) => {
  shortcuts.set(normalizeKey(key), {
    handler,
    preventDefault: options.preventDefault ?? true,
    stopPropagation: options.stopPropagation ?? false,
    global: options.global ?? false,
    repeat: options.repeat ?? false,
    inFields: options.inFields ?? false
  });
};

/** Space and Enter belong to the focused control (a button, a menu item, a switch): it acts */
const ACTIVATED_BY_KEY =
  'button, a[href], select, summary, [role="button"], [role^="menuitem"], [role="checkbox"], [role="radio"], [role="switch"], [role="tab"], [role="option"]';

const NON_TEXT_INPUTS = new Set([
  'button',
  'checkbox',
  'color',
  'file',
  'hidden',
  'image',
  'radio',
  'range',
  'reset',
  'submit'
]);

/**
 * Delete and Backspace act on what has the focus: a marker reached with Tab is removed; from a
 * control outside the timeline (the library, the Inspector) or in the Mixer under it nothing on
 * the timeline goes; else the selected marker, or the selected clip
 */
function deleteWhatHasFocus() {
  const $focus = /** @type {HTMLElement | null} */ (document.activeElement);
  const markerId = /** @type {HTMLElement | null} */ (
    $focus?.closest?.('.marker-pin[data-marker-id]')
  )?.dataset.markerId;
  if (markerId) return actionHandlers.get('deleteMarker')?.(markerId) ?? false;
  if (
    $focus &&
    $focus !== document.body &&
    (!$focus.closest('.studio-timeline') || $focus.closest(`#${ELEMENT_ID.MIXER}`))
  ) {
    return false;
  }

  if (actionHandlers.get('deleteSelectedMarker')?.()) return true;

  const deleteTrack = actionHandlers.get('deleteSelectedTrack');
  if (!deleteTrack) return false;
  deleteTrack();
  return true;
}

export const unregister = key => {
  shortcuts.delete(normalizeKey(key));
};

export const has = key => shortcuts.has(normalizeKey(key));

export const setActionHandler = (action, handler) => {
  actionHandlers.set(action, handler);
};

export const clearActionHandler = action => {
  actionHandlers.delete(action);
};

function registerDefaults() {
  // Undo and redo the project (ADR 008); in a text field the field's own undo runs
  register('Ctrl+z', () => project.undo().ok);
  register('Ctrl+Shift+Z', () => project.redo().ok);
  register('Ctrl+y', () => project.redo().ok);

  // Save and the export preview, as their buttons do (the header owns them), also while typing in
  // the Inspector; the browser's own Save page and search field give way
  register('Ctrl+s', () => actionHandlers.get('save')?.() ?? false, { inFields: true });
  register('Ctrl+e', () => actionHandlers.get('preview')?.() ?? false, { inFields: true });

  register('Escape', () => {
    if (CutService.isActive()) {
      CutService.cancel();

      return true;
    }

    if (ToolMode.isActive()) {
      ToolMode.deactivate();

      return true;
    }

    return false;
  });

  register('c', () => {
    const handler = actionHandlers.get('toggleCutMode');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  // B picks the Split tool, as C picks Cut; Shift+B divides the selected clip at the playhead
  register('b', () => {
    const handler = actionHandlers.get('toggleSplitMode');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register('Shift+b', () => actionHandlers.get('splitSelectedAtPlayhead')?.() ?? false);

  register('d', () => {
    const handler = actionHandlers.get('duplicateSelectedTrack');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register('Delete', deleteWhatHasFocus);
  register('Backspace', deleteWhatHasFocus);

  register('u', () => {
    const handler = actionHandlers.get('toggleMuteSelectedTrack');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  // Zoom: "+" is "=" or Shift+"=" depending on the keyboard layout, so accept all of them
  const zoomAction = action => () => {
    const handler = actionHandlers.get(action);

    if (handler) {
      handler();

      return true;
    }

    return false;
  };
  // Zoom keeps going while its key is held
  ['Ctrl++', 'Ctrl+Shift++', 'Ctrl+=', 'Ctrl+Shift+='].forEach(key =>
    register(key, zoomAction('zoomIn'), { repeat: true })
  );
  ['Ctrl+-', 'Ctrl+Shift+_', 'Ctrl+_'].forEach(key =>
    register(key, zoomAction('zoomOut'), { repeat: true })
  );
  register('Ctrl+0', zoomAction('zoomToFit'));

  register('i', () => {
    const handler = actionHandlers.get('toggleInspector');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register('s', () => {
    const handler = actionHandlers.get('toggleSnap');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register('m', () => {
    const handler = actionHandlers.get('addMarker');

    if (handler) {
      handler();
    }

    return true;
  });

  register('[', () => {
    const handler = actionHandlers.get('goToPreviousMarker');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register(']', () => {
    const handler = actionHandlers.get('goToNextMarker');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register('l', () => {
    const handler = actionHandlers.get('toggleLoop');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register(' ', () => {
    if (MasterClock.isPlaying()) {
      PlaybackController.pause();
    } else {
      PlaybackController.play();
    }

    return true;
  });

  register('z', () => {
    SuperZoomService.toggle();

    return true;
  });
}

const handleGlobalKeyDown = event => dispatchShortcut(event, true);
const handleKeyDown = event => dispatchShortcut(event, false);

function dispatchShortcut(event, global) {
  const shortcut = shortcuts.get(buildKeyString(event));
  if (!shortcut || shortcut.global !== global || event.isComposing) return;
  // A modal dialog owns the keyboard: Esc closes it, nothing reaches the page behind
  if (document.querySelector('dialog[open]')) {
    return;
  }

  // A control took the key already (Delete on an EQ band): it is not the page's too
  if (event.defaultPrevented) {
    return;
  }

  if (event.key !== 'Escape' && !shortcut.inFields && isInputFocused(global)) {
    return;
  }

  if (
    !global &&
    (event.key === ' ' || event.key === 'Enter') &&
    document.activeElement?.closest?.(ACTIVATED_BY_KEY)
  ) {
    return;
  }

  // One press, one action (D duplicates once): the browser's own repeat stays held back too
  if (event.repeat && !shortcut.repeat) {
    if (shortcut.preventDefault) event.preventDefault();
    if (global) event.stopPropagation();
    return;
  }

  const handled = shortcut.handler(event);

  if (handled) {
    if (shortcut.preventDefault) {
      event.preventDefault();
    }

    if (global || shortcut.stopPropagation) {
      event.stopPropagation();
    }
  }
}

/**
 * A letter is the same key whatever its case: Shift makes it "Z" on most systems, "z" with Cmd
 * on a Mac, and Caps Lock turns every one upper case
 * @param {string} key
 */
const keyName = key => (key.length === 1 ? key.toLowerCase() : key);

function buildKeyString(event) {
  const parts = [];

  if (event.ctrlKey || event.metaKey) {
    parts.push('Ctrl');
  }

  if (event.shiftKey) {
    parts.push('Shift');
  }

  if (event.altKey) {
    parts.push('Alt');
  }

  parts.push(keyName(event.key));

  return parts.join('+');
}

function normalizeKey(key) {
  if (!key.includes('+') || key === '+') {
    return keyName(key);
  }

  // "Ctrl++": the key itself is "+", which split('+') would turn into empty parts
  const endsWithPlusKey = key.endsWith('++');
  const parts = (endsWithPlusKey ? key.slice(0, -2) : key).split('+');

  if (endsWithPlusKey) {
    parts.push('+');
  }
  const modifiers = [];
  let mainKey = '';

  parts.forEach(part => {
    const normalized = part.toLowerCase();

    if (normalized === 'ctrl' || normalized === 'cmd' || normalized === 'meta') {
      modifiers.push('Ctrl');
    } else if (normalized === 'shift') {
      modifiers.push('Shift');
    } else if (normalized === 'alt') {
      modifiers.push('Alt');
    } else {
      mainKey = keyName(part);
    }
  });

  modifiers.sort();

  return [...modifiers, mainKey].join('+');
}

function isInputFocused(global) {
  const { activeElement } = document;

  if (!activeElement) {
    return false;
  }

  const { tagName } = activeElement;

  // A range or switch can keep focus while the global timeline command runs.
  if (global && activeElement instanceof HTMLInputElement) {
    return !NON_TEXT_INPUTS.has(activeElement.type);
  }
  return tagName === 'INPUT' || tagName === 'TEXTAREA' || activeElement.isContentEditable;
}
