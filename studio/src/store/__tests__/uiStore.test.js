import { describe, it, expect, beforeEach, vi } from 'vitest';
import uiStore from '../uiStore.js';

describe('uiStore', () => {
  beforeEach(() => {
    uiStore.setState({ toasts: [] });
  });

  describe('initial state', () => {
    it('has empty toasts array', () => {
      const state = uiStore.getState();

      expect(state.toasts).toEqual([]);
    });
  });

  describe('advanced', () => {
    it('is on by default, and the switch turns it off and on', () => {
      expect(uiStore.getState().advanced).toBe(true);

      uiStore.actions.setAdvanced(false);
      expect(uiStore.getState().advanced).toBe(false);

      uiStore.actions.setAdvanced(true);
      expect(uiStore.getState().advanced).toBe(true);
    });
  });

  describe('soloBuses', () => {
    it('solos buses one by one, and clears them all', () => {
      expect(uiStore.getState().soloBuses).toEqual([]);

      uiStore.actions.setSolo('drums', true);
      uiStore.actions.setSolo('vocals', true);
      uiStore.actions.setSolo('drums', true);
      expect(uiStore.getState().soloBuses).toEqual(['drums', 'vocals']);

      uiStore.actions.setSolo('drums', false);
      expect(uiStore.getState().soloBuses).toEqual(['vocals']);

      uiStore.actions.clearSolo();
      expect(uiStore.getState().soloBuses).toEqual([]);
    });
  });

  describe('sideColumnWidth', () => {
    it("is the layout's own until dragged, then the width dragged to", () => {
      expect(uiStore.getState().sideColumnWidth).toBe(null);

      uiStore.actions.setSideColumnWidth(480);
      expect(uiStore.getState().sideColumnWidth).toBe(480);
    });
  });

  describe('the Mixer', () => {
    it('is closed until opened', () => {
      expect(uiStore.getState().mixerOpen).toBe(false);

      uiStore.actions.setMixerOpen(true);
      expect(uiStore.getState().mixerOpen).toBe(true);
      uiStore.actions.setMixerOpen(false);
    });
  });

  describe('pushToast', () => {
    it('adds a toast with auto-generated id', () => {
      uiStore.actions.pushToast({ type: 'success', msg: 'Saved!' });

      const state = uiStore.getState();

      expect(state.toasts).toHaveLength(1);
      expect(state.toasts[0].id).toMatch(/^toast-\d+$/);
    });

    it('adds toast with type and message', () => {
      uiStore.actions.pushToast({ type: 'error', msg: 'Failed to save' });

      const state = uiStore.getState();
      const toast = state.toasts[0];

      expect(toast.type).toBe('error');
      expect(toast.msg).toBe('Failed to save');
    });

    it('defaults type to info', () => {
      uiStore.actions.pushToast({ msg: 'Info message' });

      const state = uiStore.getState();

      expect(state.toasts[0].type).toBe('info');
    });

    it('includes optional details', () => {
      uiStore.actions.pushToast({ type: 'error', msg: 'Error', details: 'Stack trace...' });

      const state = uiStore.getState();

      expect(state.toasts[0].details).toBe('Stack trace...');
    });

    it('adds multiple toasts in order', () => {
      uiStore.actions.pushToast({ type: 'info', msg: 'First' });
      uiStore.actions.pushToast({ type: 'info', msg: 'Second' });
      uiStore.actions.pushToast({ type: 'info', msg: 'Third' });

      const state = uiStore.getState();

      expect(state.toasts).toHaveLength(3);
      expect(state.toasts[0].msg).toBe('First');
      expect(state.toasts[1].msg).toBe('Second');
      expect(state.toasts[2].msg).toBe('Third');
    });

    it('generates unique ids for each toast', () => {
      uiStore.actions.pushToast({ msg: 'Toast 1' });
      uiStore.actions.pushToast({ msg: 'Toast 2' });

      const state = uiStore.getState();

      expect(state.toasts[0].id).not.toBe(state.toasts[1].id);
    });
  });

  describe('removeToast', () => {
    it('removes a toast by id', () => {
      uiStore.actions.pushToast({ msg: 'First' });
      uiStore.actions.pushToast({ msg: 'Second' });

      const state = uiStore.getState();
      const firstToastId = state.toasts[0].id;

      uiStore.actions.removeToast(firstToastId);

      const newState = uiStore.getState();

      expect(newState.toasts).toHaveLength(1);
      expect(newState.toasts[0].msg).toBe('Second');
    });

    it('handles removing non-existent toast', () => {
      uiStore.actions.pushToast({ msg: 'First' });
      uiStore.actions.removeToast('nonexistent-id');

      const state = uiStore.getState();

      expect(state.toasts).toHaveLength(1);
    });
  });

  describe('subscription', () => {
    it('notifies subscribers on state change', () => {
      const callback = vi.fn();
      const unsubscribe = uiStore.subscribe(callback);

      uiStore.actions.pushToast({ msg: 'Test' });

      expect(callback).toHaveBeenCalled();

      unsubscribe();
    });

    it('stops notifying after unsubscribe', () => {
      const callback = vi.fn();
      const unsubscribe = uiStore.subscribe(callback);

      unsubscribe();
      uiStore.actions.pushToast({ msg: 'Test' });

      expect(callback).not.toHaveBeenCalled();
    });
  });
});
