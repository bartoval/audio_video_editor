import { describe, it, expect, vi, afterEach } from 'vitest';
import {
  clearSideColumnWidth,
  readSideColumnWidth,
  saveSideColumnWidth
} from '../layoutPreferences';

describe('layoutPreferences', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  it('keeps the side column width across visits, until given back', () => {
    expect(readSideColumnWidth()).toBe(null);

    saveSideColumnWidth(612.4);
    expect(readSideColumnWidth()).toBe(612);

    clearSideColumnWidth();
    expect(readSideColumnWidth()).toBe(null);
  });

  it('reads nothing it cannot use', () => {
    localStorage.setItem('studio.sideColumnWidth', 'wide');
    expect(readSideColumnWidth()).toBe(null);
  });

  it('works without storage: nothing kept, nothing thrown', () => {
    const blocked = () => {
      throw new DOMException('blocked', 'SecurityError');
    };
    vi.stubGlobal('localStorage', { getItem: blocked, setItem: blocked, removeItem: blocked });

    expect(() => saveSideColumnWidth(500)).not.toThrow();
    expect(readSideColumnWidth()).toBe(null);
    expect(() => clearSideColumnWidth()).not.toThrow();
  });
});
