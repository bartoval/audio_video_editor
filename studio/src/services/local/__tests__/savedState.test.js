import { describe, it, expect } from 'vitest';
import { hasSavedState, savedState } from '../savedState';

describe('savedState', () => {
  it('keeps the project document, with its markers, and nothing saved beside it', () => {
    const project = { version: 2, video: null, rows: [], clips: {}, markers: [{ time: 1 }] };

    expect(savedState({ project, tracks: [{ id: 'old' }], markers: [{ time: 9 }] })).toEqual({
      project
    });
  });

  it('does not save the facts of the video file: they are read from it when it opens', () => {
    const project = { version: 2, video: { duration: 6, displayAspectRatio: '16:9' }, clips: {} };

    expect(savedState({ project }).project.video).toBeNull();
  });

  it('keeps clips and markers of a project not saved since the project document came', () => {
    expect(savedState({ tracks: [{ id: 'a' }], markers: [{ time: 2 }] })).toEqual({
      tracks: [{ id: 'a' }],
      markers: [{ time: 2 }]
    });
  });

  it('tells a saved project from a record without one', () => {
    expect(hasSavedState({ project: {} })).toBe(true);
    expect(hasSavedState({ tracks: [] })).toBe(true);
    expect(hasSavedState({ title: 'New' })).toBe(false);
    expect(hasSavedState(null)).toBe(false);
  });
});
