/**
 * ShortcutService - Keyboard shortcut management
 */

import * as ToolMode from './ToolMode';
import * as CutService from './CutService';
import * as SuperZoomService from './SuperZoomService';
import PlaybackController from './PlaybackController';
import { MasterClock } from '../lib';
import { project } from '../project';

const shortcuts = new Map();
const actionHandlers = new Map();
let isInitialized = false;

export const init = () => {
  if (isInitialized) {
    return;
  }

  registerDefaults();
  document.addEventListener('keydown', handleKeyDown);
  isInitialized = true;
};

export const destroy = () => {
  document.removeEventListener('keydown', handleKeyDown);
  shortcuts.clear();
  actionHandlers.clear();
  isInitialized = false;
};

export const register = (key, handler, options = {}) => {
  shortcuts.set(normalizeKey(key), {
    handler,
    preventDefault: options.preventDefault ?? true,
    stopPropagation: options.stopPropagation ?? false
  });
};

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

  register('d', () => {
    const handler = actionHandlers.get('duplicateSelectedTrack');

    if (handler) {
      handler();

      return true;
    }

    return false;
  });

  register('Delete', () => {
    const deleteMarker = actionHandlers.get('deleteSelectedMarker');

    if (deleteMarker && deleteMarker()) {
      return true;
    }

    const deleteTrack = actionHandlers.get('deleteSelectedTrack');

    if (deleteTrack) {
      deleteTrack();

      return true;
    }

    return false;
  });

  register('Backspace', () => {
    const deleteMarker = actionHandlers.get('deleteSelectedMarker');

    if (deleteMarker && deleteMarker()) {
      return true;
    }

    const deleteTrack = actionHandlers.get('deleteSelectedTrack');

    if (deleteTrack) {
      deleteTrack();

      return true;
    }

    return false;
  });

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
  ['Ctrl++', 'Ctrl+Shift++', 'Ctrl+=', 'Ctrl+Shift+='].forEach(key =>
    register(key, zoomAction('zoomIn'))
  );
  ['Ctrl+-', 'Ctrl+Shift+_', 'Ctrl+_'].forEach(key => register(key, zoomAction('zoomOut')));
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

function handleKeyDown(event) {
  // A modal dialog owns the keyboard: Esc closes it, nothing reaches the page behind
  if (document.querySelector('dialog[open]')) {
    return;
  }

  if (event.key !== 'Escape' && isInputFocused()) {
    return;
  }

  const shortcut = shortcuts.get(buildKeyString(event));

  if (!shortcut) {
    return;
  }

  const handled = shortcut.handler(event);

  if (handled) {
    if (shortcut.preventDefault) {
      event.preventDefault();
    }

    if (shortcut.stopPropagation) {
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

function isInputFocused() {
  const { activeElement } = document;

  if (!activeElement) {
    return false;
  }

  const { tagName } = activeElement;

  return tagName === 'INPUT' || tagName === 'TEXTAREA' || activeElement.isContentEditable;
}
