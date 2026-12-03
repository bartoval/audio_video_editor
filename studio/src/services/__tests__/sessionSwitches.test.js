import { describe, it, expect, vi, beforeEach } from 'vitest';
import uiStore from '../../store/uiStore';
import SnappingService from '../SnappingService';
import * as SuperZoomService from '../SuperZoomService';

describe('session switches (uiStore)', () => {
  beforeEach(() => {
    uiStore.actions.setSnapEnabled(true);
    uiStore.actions.setSuperZoomEnabled(true);
  });

  it('keeps snapping on or off in uiStore, and tells the snapping listeners', () => {
    const listener = vi.fn();
    const unsubscribe = SnappingService.onChange(listener);

    SnappingService.setEnabled(false);

    expect(uiStore.getState().snapEnabled).toBe(false);
    expect(SnappingService.isEnabled()).toBe(false);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
  });

  it('keeps SuperZoom on or off in uiStore, with the body class and the listeners', () => {
    const listener = vi.fn();
    const unsubscribe = SuperZoomService.onChange(listener);

    SuperZoomService.toggle();

    expect(uiStore.getState().superZoomEnabled).toBe(false);
    expect(SuperZoomService.isActive()).toBe(false);
    expect(document.body.classList.contains('superzoom-enabled')).toBe(false);
    expect(listener).toHaveBeenCalledWith(expect.objectContaining({ isEnabled: false }));

    uiStore.actions.setSuperZoomEnabled(true);
    expect(document.body.classList.contains('superzoom-enabled')).toBe(true);
    unsubscribe();
  });
});
