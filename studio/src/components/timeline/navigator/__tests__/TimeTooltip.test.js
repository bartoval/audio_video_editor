import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import TimeTooltip from '../TimeTooltip';

describe('TimeTooltip', () => {
  let tooltip;
  const $tip = () => document.querySelector('.time-tooltip');
  const clip = {
    getLabel: () => 'music',
    getStart: () => 0,
    getEnd: () => 12,
    getDuration: () => 12
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    // A box measured only while shown: hidden, a real one is 0 px wide
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function () {
      return this.classList?.contains('visible') ? 280 : 0;
    });
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function () {
      return this.classList?.contains('visible') ? 40 : 0;
    });
    tooltip = new TimeTooltip();
  });

  afterEach(() => {
    tooltip.destroy();
    vi.restoreAllMocks();
  });

  it('stays inside the window next to its right edge', () => {
    tooltip.showTrack(clip, 3, window.innerWidth - 10, 100, 120);

    const left = parseFloat($tip().style.left);
    expect(left + 280).toBeLessThanOrEqual(window.innerWidth - 8);
  });

  it('sits under the clip it reads, centred on the pointer', () => {
    tooltip.showTrack(clip, 3, 500, 100, 120);

    expect(parseFloat($tip().style.left)).toBe(500 - 140);
    expect(parseFloat($tip().style.top)).toBe(128);
  });
});
