import { describe, it, expect } from 'vitest';
import { placeBeside } from '../place';

const viewport = { width: 1000, height: 800 };
const box = { width: 200, height: 100 };

describe('placeBeside', () => {
  it('puts the box above the anchor, centred on it', () => {
    const anchor = { left: 400, top: 600, width: 100, height: 30 };

    expect(placeBeside(anchor, box, { viewport })).toEqual({
      left: 350,
      top: 490,
      placement: 'top',
      arrow: 100
    });
  });

  it('points its arrow at the anchor, clear of the rounded corners', () => {
    const nearEdge = placeBeside({ left: 0, top: 600, width: 40, height: 30 }, box, { viewport });
    expect(nearEdge.arrow).toBe(16);
    expect(
      placeBeside({ left: 990, top: 600, width: 10, height: 30 }, box, { viewport }).arrow
    ).toBe(184);
  });

  it('goes below when there is no room above, and back above when below does not fit', () => {
    expect(
      placeBeside({ left: 400, top: 20, width: 100, height: 30 }, box, { viewport }).placement
    ).toBe('bottom');
    expect(
      placeBeside({ left: 400, top: 750, width: 100, height: 30 }, box, {
        viewport,
        placement: 'bottom'
      })
    ).toMatchObject({ placement: 'top', top: 640 });
  });

  it('stays inside the viewport near its edges', () => {
    expect(placeBeside({ left: 0, top: 600, width: 40, height: 30 }, box, { viewport }).left).toBe(
      8
    );
    expect(
      placeBeside({ left: 980, top: 600, width: 20, height: 30 }, box, { viewport }).left
    ).toBe(792);
  });
});
