import { describe, it, expect, beforeEach } from 'vitest';

import RulerView from '../RulerView';
import { MARGIN } from '../../../../../config/ui';

const VIEW_WIDTH = 924;

describe('RulerView position', () => {
  let ruler;

  /** The ruler drawn `width` pixels wide (its margin added), in a view of VIEW_WIDTH */
  const drawn = width => {
    ruler.$node.querySelector('svg').setAttribute('width', String(width + MARGIN));
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    ruler = new RulerView(document.body);
    Object.defineProperty(ruler.$node, 'offsetWidth', { value: VIEW_WIDTH });
  });

  it('stays at the start of a timeline that fits the view, float noise included', () => {
    // A timeline fitted to its clips: its width is the view's, give or take a rounding error
    drawn(VIEW_WIDTH - 1.1368683772161603e-13);

    ruler.moveTo(5000);
    expect(ruler.getPosX()).toBe(0);

    ruler.updateFrame(10);
    expect(ruler.getPosX()).toBe(0);
  });

  it('stays at the start of a timeline wider than the view by less than its margin', () => {
    drawn(VIEW_WIDTH - MARGIN / 2);

    ruler.moveTo(5000);

    expect(ruler.getPosX()).toBe(0);
  });

  it('scrolls a longer timeline up to its end, and never before its start', () => {
    drawn(3000);

    ruler.moveTo(10000);
    expect(ruler.getPosX()).toBe(3000 + MARGIN - VIEW_WIDTH - MARGIN);

    ruler.moveTo(0);
    expect(ruler.getPosX()).toBe(0);
  });
});
