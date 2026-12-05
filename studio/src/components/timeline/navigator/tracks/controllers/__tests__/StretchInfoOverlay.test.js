import { describe, it, expect, beforeEach } from 'vitest';
import StretchInfoOverlay from '../StretchInfoOverlay';

describe('StretchInfoOverlay', () => {
  let overlay;
  const $node = () => document.querySelector('.stretch-info-overlay');

  beforeEach(() => {
    document.body.innerHTML = '';
    overlay = new StretchInfoOverlay({ originalDuration: 10 }, document.body);
  });

  it('shows beside the edge dragged: at the clip end, or at its start', () => {
    overlay.show('end');
    expect($node().classList.contains('visible')).toBe(true);
    expect($node().classList.contains('stretch-info-overlay--end')).toBe(true);

    overlay.show('start');
    expect($node().classList.contains('stretch-info-overlay--start')).toBe(true);
    expect($node().classList.contains('stretch-info-overlay--end')).toBe(false);

    overlay.hide();
    expect($node().classList.contains('visible')).toBe(false);
  });
});
