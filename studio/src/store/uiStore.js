// @ts-check

/**
 * UI Store - the session state of the editor (ADR 008): not saved, not undoable.
 * The active tool, snapping and SuperZoom on or off, Advanced on or off, library audio being
 * dragged, the side column's width, the Mixer open or closed, whether the Inspector has changes
 * not applied, the buses soloed, and toasts. Services such as
 * ToolMode, SnappingService and SuperZoomService are facades over it.
 */
import { createStore } from './createStore';

const initialState = {
  toasts: [],
  toolMode: null,
  /** Clips and markers snap to the grid, clip edges, markers and playhead */
  snapEnabled: true,
  /** Hovering a clip shows its waveform magnified */
  superZoomEnabled: true,
  /** Production projects show more controls where they belong (ADR 018 §6); on by default */
  advanced: true,
  /** Audio from the library is being dragged: the timeline shows where it can drop */
  draggingAudio: false,
  /** The side column's width as dragged, px; null: the layout's own (--side-column-width) */
  sideColumnWidth: null,
  /** The Mixer's drawer under the timeline (ADR 018 §3): closed until opened */
  mixerOpen: false,
  /** Buses soloed, by id: the mix leaves out what they do not hear (ADR 018, ADR 028) */
  /** @type {string[]} */
  soloBuses: []
};

let toastIdCounter = 0;

const uiStore = createStore(initialState, {
  actions: {
    pushToast(state, toast) {
      const id = `toast-${++toastIdCounter}`;
      const newToast = {
        id,
        type: toast.type || 'info',
        msg: toast.msg,
        details: toast.details
      };

      return {
        toasts: [...state.toasts, newToast]
      };
    },

    removeToast(state, id) {
      return {
        toasts: state.toasts.filter(toast => toast.id !== id)
      };
    },

    setToolMode(state, mode) {
      if (state.toolMode === mode) {
        return state;
      }

      return { toolMode: mode };
    },

    clearToolMode(state) {
      if (state.toolMode === null) {
        return state;
      }

      return { toolMode: null };
    },

    toggleToolMode(state, mode) {
      return { toolMode: state.toolMode === mode ? null : mode };
    },

    /** @param {boolean} enabled */
    setSnapEnabled(state, enabled) {
      return state.snapEnabled === enabled ? undefined : { snapEnabled: enabled };
    },

    /** @param {boolean} enabled */
    setSuperZoomEnabled(state, enabled) {
      return state.superZoomEnabled === enabled ? undefined : { superZoomEnabled: enabled };
    },

    /** @param {boolean} enabled */
    setAdvanced(state, enabled) {
      return state.advanced === enabled ? undefined : { advanced: enabled };
    },

    /** @param {boolean} dragging */
    setDraggingAudio(state, dragging) {
      return state.draggingAudio === dragging ? undefined : { draggingAudio: dragging };
    },

    /** @param {number} width - px */
    setSideColumnWidth(state, width) {
      return state.sideColumnWidth === width ? undefined : { sideColumnWidth: width };
    },

    /** @param {boolean} open */
    setMixerOpen(state, open) {
      return state.mixerOpen === open ? undefined : { mixerOpen: open };
    },

    /**
     * Solo a bus, or stop soloing it
     * @param {string} busId
     * @param {boolean} soloed
     */
    setSolo(state, busId, soloed) {
      if (state.soloBuses.includes(busId) === soloed) return undefined;
      return {
        soloBuses: soloed ? [...state.soloBuses, busId] : state.soloBuses.filter(id => id !== busId)
      };
    },

    /** No bus soloed */
    clearSolo(state) {
      return state.soloBuses.length ? { soloBuses: [] } : undefined;
    }
  }
});

export default uiStore;
