import { describe, it, expect } from 'vitest';
import {
  COMPRESSOR_FIELDS,
  DEESSER_FIELDS,
  GATE_FIELDS,
  createCompressor
} from '../../../../../project/dynamics';
import {
  DYNAMICS_SLOTS,
  POSITIONS,
  fieldRow,
  formatField,
  levelShare,
  reductionShare,
  summarizeSlot
} from '../dynamicsRows';

const slot = type => DYNAMICS_SLOTS.find(rows => rows.type === type);
const names = rows => rows.map(({ name }) => name);

describe('dynamics rows', () => {
  it('has a row for every field of each table, in its order', () => {
    const tables = { gate: GATE_FIELDS, compressor: COMPRESSOR_FIELDS, deesser: DEESSER_FIELDS };

    DYNAMICS_SLOTS.forEach(({ type, shown, advanced }) => {
      expect([...names(shown), ...names(advanced)].sort()).toEqual(
        Object.keys(tables[type]).sort()
      );
    });
  });

  it('shows the compressor makeup after release, and puts knee and the gate times apart', () => {
    expect(names(slot('compressor').shown)).toEqual([
      'threshold',
      'ratio',
      'attack',
      'release',
      'makeup'
    ]);
    expect(names(slot('compressor').advanced)).toEqual(['knee']);
    expect(names(slot('gate').shown)).toEqual(['threshold', 'depth']);
    expect(names(slot('gate').advanced)).toEqual(['attack', 'hold', 'release']);
    expect(names(slot('deesser').advanced)).toEqual([]);
  });

  it('spans each field from its minimum to its maximum, never past them', () => {
    Object.entries({ ...GATE_FIELDS, ...COMPRESSOR_FIELDS, ...DEESSER_FIELDS }).forEach(
      ([name, field]) => {
        const row = fieldRow(name, field);
        expect(row.value(0)).toBe(field.min);
        expect(row.value(POSITIONS)).toBe(field.max);
        expect(row.value(-10)).toBe(field.min);
        expect(row.value(POSITIONS * 2)).toBe(field.max);
        expect(row.position(field.min)).toBe(0);
        expect(row.position(field.max)).toBe(POSITIONS);
      }
    );
  });

  it('finds each default again at its step', () => {
    Object.entries({ ...GATE_FIELDS, ...COMPRESSOR_FIELDS, ...DEESSER_FIELDS }).forEach(
      ([name, field]) => {
        const row = fieldRow(name, field);
        const back = row.value(row.position(field.value));
        expect(Math.abs(back - field.value)).toBeLessThanOrEqual(Math.abs(field.value) * 0.05);
      }
    );
  });

  it('gives short times more of the fader than long ones', () => {
    const release = fieldRow('release', COMPRESSOR_FIELDS.release);
    // 10 to 1000 ms: half the fader is under a quarter of a second
    expect(release.value(POSITIONS / 2)).toBeLessThanOrEqual(260);
  });

  it('fills makeup from 0 dB, the others from their minimum', () => {
    const makeup = fieldRow('makeup', COMPRESSOR_FIELDS.makeup);
    expect(makeup.value(makeup.origin)).toBe(0);
    expect(fieldRow('threshold', GATE_FIELDS.threshold).origin).toBe(0);
  });

  it('shows values with their units; decibels and ratios always with a tenth, so no digit comes and goes', () => {
    expect(formatField(-18, COMPRESSOR_FIELDS.threshold)).toBe('−18.0 dB');
    expect(formatField(-17.8, COMPRESSOR_FIELDS.threshold)).toBe('−17.8 dB');
    expect(formatField(6, COMPRESSOR_FIELDS.makeup)).toBe('+6.0 dB');
    expect(formatField(6, DEESSER_FIELDS.amount)).toBe('6.0 dB');
    expect(formatField(4, COMPRESSOR_FIELDS.ratio)).toBe('4.0:1');
    expect(formatField(6500, DEESSER_FIELDS.frequency)).toBe('6.5 kHz');
    expect(formatField(150, GATE_FIELDS.release)).toBe('150 ms');
  });

  it('moves an arrow key to the next value, however fine the steps', () => {
    const makeup = fieldRow('makeup', COMPRESSOR_FIELDS.makeup);
    const zero = makeup.position(0);
    expect(makeup.value(makeup.next(zero, 1))).toBe(0.1);
    expect(makeup.value(makeup.next(zero, -1))).toBe(-0.1);
    expect(makeup.next(POSITIONS, 1)).toBe(POSITIONS);
    expect(makeup.next(0, -1)).toBe(0);
    // A steep end of a taper: still the next value, not the same one again
    const release = fieldRow('release', GATE_FIELDS.release);
    expect(release.value(release.next(0, 1))).toBeGreaterThan(GATE_FIELDS.release.min);
  });

  it('reads typed values in the field unit', () => {
    const frequency = fieldRow('frequency', DEESSER_FIELDS.frequency);
    expect(frequency.value(frequency.parse('6.5k'))).toBeCloseTo(6500, -2);
    const threshold = fieldRow('threshold', COMPRESSOR_FIELDS.threshold);
    expect(threshold.value(threshold.parse('−24'))).toBe(-24);
  });

  it('sums a slot up: off, threshold, ratio with what it takes away, frequency', () => {
    const compressor = { ...createCompressor(), ratio: 4 };
    expect(summarizeSlot('compressor', compressor, -3.62)).toBe('4.0:1 · −3.6 dB');
    expect(summarizeSlot('compressor', compressor, null)).toBe('4.0:1');
    expect(summarizeSlot('compressor', { ...compressor, on: false }, -2)).toBe('Off');
    expect(summarizeSlot('gate', { on: true, threshold: -45 }, null)).toBe('−45.0 dB');
    expect(summarizeSlot('deesser', { on: true, frequency: 6500 }, null)).toBe('6.5 kHz');
  });

  it('fills the meters from what is read, empty while nothing is', () => {
    expect(reductionShare(-12)).toBe(0.5);
    expect(reductionShare(null)).toBe(null);
    expect(levelShare(-30)).toBe(0.5);
    expect(levelShare(-Infinity)).toBe(null);
    expect(levelShare(null)).toBe(null);
  });
});
