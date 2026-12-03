// @ts-check

/**
 * EventService - the local event bus: one-shot signals between components that do not
 * know each other (a video loaded, a side panel tab chosen). State is not sent here: it
 * lives in the stores, and changes to the project are commands (ADR 008).
 */

/** @type {Map<string, Set<(data: any) => void>>} */
const listeners = new Map();

/**
 * @param {string} event
 * @param {(data: any) => void} callback
 * @returns {() => void} unsubscribe
 */
export const on = (event, callback) => {
  if (!listeners.has(event)) {
    listeners.set(event, new Set());
  }

  listeners.get(event)?.add(callback);

  return () => listeners.get(event)?.delete(callback);
};

/**
 * @param {string} event
 * @param {any} [data]
 */
export const emitLocal = (event, data) => {
  listeners.get(event)?.forEach(callback => {
    try {
      callback(data);
    } catch (error) {
      console.error('[EventService] Listener error:', error);
    }
  });
};
