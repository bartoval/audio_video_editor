import { describe, it, expect } from 'vitest';
import ZoneListView from '../ZoneListView';

/** Rows 88 px high, 8 px apart: 0-88, 96-184, 192-280 */
const rows = [0, 96, 192].map(top => {
  const row = document.createElement('div');
  row.getBoundingClientRect = () => ({ top, bottom: top + 88, height: 88 });
  return row;
});
const at = clientY => ZoneListView.prototype.getGroupAtY.call({ getGroups: () => rows }, clientY);

describe('ZoneListView.getGroupAtY', () => {
  it('finds the row under the pointer', () => {
    expect(at(44)).toEqual({ group: rows[0], isNewRow: false, insertBefore: null });
    expect(at(140)).toEqual({ group: rows[1], isNewRow: false, insertBefore: null });
  });

  it("makes a new row on a row's top or bottom edge, and in the gap between rows", () => {
    // Top edge of the first row: a new first row
    expect(at(5)).toEqual({ group: null, isNewRow: true, insertBefore: rows[0] });
    // Bottom edge of the first row, the gap, the top edge of the second: between them
    for (const y of [84, 92, 100]) {
      expect(at(y), `at ${y}`).toEqual({ group: null, isNewRow: true, insertBefore: rows[1] });
    }
    // Bottom edge of the last row, and below it: a new last row
    expect(at(275)).toEqual({ group: null, isNewRow: true, insertBefore: null });
    expect(at(400)).toEqual({ group: null, isNewRow: true, insertBefore: null });
  });

  it('makes a new row above the first one', () => {
    expect(at(-10)).toEqual({ group: null, isNewRow: true, insertBefore: rows[0] });
  });
});
