import { describe, it, expect } from 'vitest';
import { readMethod } from '../rings';

describe('readMethod', () => {
  it('prefers read-only sync access handles, then FileReaderSync, and a slice only last', () => {
    expect(readMethod({ sharedHandles: true, fileReaderSync: true })).toBe('sync');
    expect(readMethod({ sharedHandles: true, fileReaderSync: false })).toBe('sync');
    expect(readMethod({ sharedHandles: false, fileReaderSync: true })).toBe('reader');
    expect(readMethod({ sharedHandles: false, fileReaderSync: false })).toBe('slice');
  });
});
