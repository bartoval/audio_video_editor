import { describe, it, expect } from 'vitest';
import { migrateProject } from '..';
import { pannerToStereoPan } from '../migrate';

describe('migrateProject', () => {
  it('reads the clips and markers saved by version 1', () => {
    const { project } = migrateProject(
      {
        tracks: [
          {
            id: 'b',
            groupId: 'row-2',
            idTrack: 'song.wav',
            label: 'B',
            startTime: 8,
            durationTime: 16,
            sourceStart: 4,
            sourceEnd: 12,
            stretchFactor: 2,
            derivedId: 'render-b',
            panValue: 0.25,
            muted: true
          },
          {
            id: 'a',
            groupId: 'row-1',
            idTrack: 'song.wav',
            startTime: 0,
            durationTime: 10,
            fadeIn: 1
          }
        ],
        markers: [
          { id: 'm2', time: 9, label: 'Two', type: 'scene' },
          { id: 'm1', time: 3 }
        ]
      },
      { video: { duration: 30, displayAspectRatio: '16:9' } }
    );

    expect(project.version).toBe(4);
    expect(project.video).toEqual({ duration: 30, displayAspectRatio: '16:9' });
    expect(project.rows).toEqual([{ id: 'row-2' }, { id: 'row-1' }]);
    expect(project.clips.b).toMatchObject({
      rowId: 'row-2',
      audioId: 'song.wav',
      start: 8,
      source: { start: 4, end: 12 },
      stretch: 2,
      pan: pannerToStereoPan(0.25),
      muted: true
    });
    expect(project.clips.a).toMatchObject({
      source: { start: 0, end: 10 },
      stretch: 1,
      fadeIn: 1,
      fadeOut: 0
    });
    expect(project.markers.map(marker => [marker.id, marker.type])).toEqual([
      ['m1', 'user'],
      ['m2', 'scene']
    ]);
  });

  it('reads the region of clips saved before regions were stored', () => {
    const { project } = migrateProject({
      tracks: [
        // A piece from 4 s of the file, its stored render reloaded once
        {
          id: 'r',
          idTrack: 'a',
          derivedId: 'd',
          durationTime: 15,
          stretchFactor: 1.5,
          start: 4,
          startTimeBuffer: 0
        },
        // A copy: `start` came out a second early
        { id: 'c', idTrack: 'a', durationTime: 5, start: 9, startTimeBuffer: 10 }
      ]
    });

    expect(project.clips.r.source).toEqual({ start: 4, end: 14 });
    expect(project.clips.c.source).toEqual({ start: 10, end: 15 });
    // No saved row: each clip on a row of its own
    expect(project.rows).toHaveLength(2);
  });

  it('reads the project document a saved state keeps', () => {
    const document = {
      version: 4,
      edgeFades: true,
      video: null,
      bpm: 100,
      rows: [{ id: 'r' }],
      clips: {},
      markers: []
    };

    expect(migrateProject({ video: '/file', project: document, markers: [] }).project).toEqual(
      document
    );
  });

  it('takes the markers saved beside a project document', () => {
    const document = { version: 2, video: null, bpm: 120, rows: [], clips: {}, markers: [] };

    const { project } = migrateProject({ project: document, markers: [{ id: 'm', time: 4 }] });

    expect(project.markers).toEqual([{ id: 'm', time: 4, label: '', type: 'user' }]);
  });

  it('takes a project of the current version as it is', () => {
    const saved = {
      version: 4,
      edgeFades: false,
      video: null,
      bpm: 100,
      rows: [{ id: 'r' }],
      clips: {},
      markers: []
    };

    expect(migrateProject(saved).project).toEqual(saved);
  });

  it('gives clips saved before the EQ none', () => {
    const clip = {
      id: 'a',
      rowId: 'r',
      audioId: 'song.wav',
      start: 0,
      source: { start: 0, end: 1 }
    };
    const saved = { version: 3, rows: [{ id: 'r' }], clips: { a: clip }, markers: [] };

    expect(migrateProject(saved).project.clips.a).toEqual({ ...clip, eq: null });
  });

  it('turns the edge fades on for projects saved before they existed', () => {
    const saved = { version: 3, rows: [], clips: {}, markers: [] };

    expect(migrateProject(saved).project).toMatchObject({ version: 4, edgeFades: true });
    expect(migrateProject({ tracks: [] }).project.edgeFades).toBe(true);
  });

  it('moves the pan of version 2 to where a StereoPannerNode sounds the same', () => {
    const clip = pan => ({ id: pan, rowId: 'r', audioId: 'a', start: 0, pan });
    const pans = [-1, -0.8, -0.5, 0, 0.25, 0.5, 1];
    const saved = {
      version: 2,
      rows: [{ id: 'r' }],
      clips: Object.fromEntries(pans.map(pan => [pan, clip(pan)])),
      markers: []
    };

    const { project } = migrateProject(saved);

    expect(project.version).toBe(4);
    // What the PannerNode at (x, 0, 1 - |x|) played: atan(x / (1 - |x|)) in quarter turns
    expect(pans.map(pan => project.clips[pan].pan)).toEqual([
      -1,
      (-2 / Math.PI) * Math.atan(4),
      -0.5,
      0,
      (2 / Math.PI) * Math.atan(1 / 3),
      0.5,
      1
    ]);
    // A project saved again is version 4: its pan is not moved twice
    expect(migrateProject(project).project.clips[0.25].pan).toBe(project.clips[0.25].pan);
  });
});
