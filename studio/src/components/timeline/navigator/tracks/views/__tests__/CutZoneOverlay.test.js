import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import CutZoneOverlay from '../CutZoneOverlay';
import { CUT_STATE } from '../../../../../../config/constants';

describe('CutZoneOverlay', () => {
  let $zone;
  let onConfirm;
  let overlay;
  const zone = { getRoot: () => $zone, getStartPosX: () => 100 };
  const $overlay = () => $zone.querySelector('.cut-zone-overlay');
  const press = () =>
    $overlay().dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));

  beforeEach(() => {
    $zone = document.createElement('div');
    document.body.append($zone);
    onConfirm = vi.fn();
    overlay = new CutZoneOverlay(document.createElement('div'), onConfirm);
  });

  afterEach(() => {
    overlay.destroy();
    $zone.remove();
  });

  it('draws the region on its clip, from where the clip starts', () => {
    overlay.update({
      state: CUT_STATE.DRAGGING,
      cutZone: { zone, startPosX: 150, endPosX: 120 }
    });

    expect($overlay().style.left).toBe('20px');
    expect($overlay().style.width).toBe('30px');
    expect($overlay().classList.contains('dragging')).toBe(true);
    expect($overlay().classList.contains('hide')).toBe(false);
  });

  it('confirms the cut on a press only once the region is ready', () => {
    overlay.update({ state: CUT_STATE.DRAGGING, cutZone: { zone, startPosX: 120, endPosX: 150 } });
    press();
    expect(onConfirm).not.toHaveBeenCalled();

    overlay.update({ state: CUT_STATE.READY, cutZone: { zone, startPosX: 120, endPosX: 150 } });
    press();
    expect(onConfirm).toHaveBeenCalledOnce();
  });

  it('leaves the clip when the cut ends', () => {
    overlay.update({ state: CUT_STATE.READY, cutZone: { zone, startPosX: 120, endPosX: 150 } });
    overlay.update({ state: CUT_STATE.INACTIVE, cutZone: null });

    expect($overlay()).toBeNull();
  });
});
