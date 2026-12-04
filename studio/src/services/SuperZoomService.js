/**
 * SuperZoomService - the magnifier over a clip's waveform. On or off is session state in
 * uiStore (ADR 008); the service keeps the shared popup and tells listeners of changes.
 */
import uiStore from '../store/uiStore';

const listeners = new Set();

let sharedPopup = null;
let activeController = null;

const isEnabled = () => uiStore.getState().superZoomEnabled;

export const enable = () => uiStore.actions.setSuperZoomEnabled(true);

export const disable = () => uiStore.actions.setSuperZoomEnabled(false);

export const toggle = () => uiStore.actions.setSuperZoomEnabled(!isEnabled());

export const isActive = isEnabled;

/**
 * Subscribe to state changes
 * @param {Function} callback
 * @returns {Function} Unsubscribe function
 */
export const onChange = callback => {
  listeners.add(callback);

  return () => listeners.delete(callback);
};

/**
 * Get or create the shared popup instance
 * @param {Function} PopupClass - The SuperZoomPopup class
 * @returns {Object} The popup instance
 */
export const getOrCreatePopup = PopupClass => {
  if (!sharedPopup) {
    sharedPopup = new PopupClass();
    sharedPopup.mount();
  }

  return sharedPopup;
};

/**
 * Set the active controller that owns the popup
 * @param {Object} controller
 */
export const setActiveController = controller => {
  activeController = controller;
};

/**
 * Hide popup if the specified controller is active
 * @param {Object} controller
 */
export const hidePopupFor = controller => {
  if (activeController === controller && sharedPopup) {
    sharedPopup.hide();
    activeController = null;
  }
};

/**
 * Destroy the shared popup instance
 */
export const destroyPopup = () => {
  if (sharedPopup) {
    sharedPopup.destroy();
    sharedPopup = null;
    activeController = null;
  }
};

function notify() {
  const state = { isEnabled: isEnabled() };

  listeners.forEach(cb => {
    try {
      cb(state);
    } catch (err) {
      console.error('[SuperZoomService] Listener error:', err);
    }
  });
}

// The body class follows the switch (CSS shows the magnifier cursor); listeners hear it
let wasEnabled = null;
const followSwitch = () => {
  const enabled = isEnabled();

  if (enabled === wasEnabled) {
    return;
  }

  const first = wasEnabled === null;
  wasEnabled = enabled;
  document.body?.classList.toggle('superzoom-enabled', enabled);

  if (!first) {
    notify();
  }
};

if (typeof document !== 'undefined') {
  followSwitch();
  uiStore.subscribe(followSwitch);
}

// Cleanup shared popup on page unload
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', destroyPopup);
}

export default {
  enable,
  disable,
  toggle,
  isActive,
  onChange,
  getOrCreatePopup,
  setActiveController,
  hidePopupFor,
  destroyPopup
};
