import { describe, it, expect, beforeEach } from 'vitest';
import { createProject, createProjectStore, describeCommands, selectors } from '..';
import { createEq } from '../eq';
import { createCompressor, createDeesser, createGate } from '../dynamics';

const { clipDuration, projectDuration } = selectors;

/** 10-20 s of song.wav at 1.5x: 15 s on the timeline from 5 s */
const STRETCHED = {
  id: 'clip',
  rowId: 'row-1',
  audioId: 'song.wav',
  start: 5,
  source: { start: 10, end: 20 },
  stretch: 1.5,
  fadeIn: 1,
  fadeOut: 2
};

describe('project commands', () => {
  let store;
  const project = () => store.getProject();
  const run = command => store.execute(command);

  beforeEach(() => {
    store = createProjectStore({ ...createProject(), rows: [{ id: 'row-1' }, { id: 'row-2' }] });
    run({ type: 'clip.add', clip: STRETCHED });
  });

  describe('clips', () => {
    it("sets a clip's EQ and removes it; undo brings each back", () => {
      const eq = createEq();
      const bright = {
        ...eq,
        bands: eq.bands.map((band, i) => (i === 4 ? { ...band, gain: 6 } : band))
      };
      expect(project().clips.clip.eq).toBeNull();

      run({ type: 'clip.setEq', clipId: 'clip', eq });
      run({ type: 'clip.setEq', clipId: 'clip', eq: bright });
      expect(project().clips.clip.eq).toEqual(bright);

      run({ type: 'clip.setEq', clipId: 'clip', eq: null });
      expect(project().clips.clip.eq).toBeNull();

      store.undo();
      expect(project().clips.clip.eq).toEqual(bright);
      store.undo();
      expect(project().clips.clip.eq).toEqual(eq);
    });

    it('refuses an EQ it cannot play, and says why', () => {
      const eq = createEq();
      const tooHigh = { ...eq, bands: [{ ...eq.bands[1], frequency: 30000 }] };

      expect(run({ type: 'clip.setEq', clipId: 'clip', eq: tooHigh }).error).toMatch(
        /band 1: frequency must be 20 to 20000 Hz/
      );
      expect(project().clips.clip.eq).toBeNull();
    });

    it('gives both pieces of a split the EQ of the clip', () => {
      run({ type: 'clip.setEq', clipId: 'clip', eq: createEq() });
      run({ type: 'clip.split', clipId: 'clip', time: 8, ids: ['left', 'right'] });

      expect(project().clips.left.eq).toEqual(createEq());
      expect(project().clips.right.eq).toEqual(createEq());
    });

    it.each([
      ['clip.setGate', 'gate', createGate(), { threshold: -30, hold: 120 }],
      ['clip.setCompressor', 'compressor', createCompressor(), { ratio: 6, place: 'beforeEq' }],
      ['clip.setDeesser', 'deesser', createDeesser(), { frequency: 7000, amount: 9 }]
    ])(
      "%s sets a clip's %s and removes it; undo brings each back",
      (type, field, value, change) => {
        const changed = { ...value, ...change };
        expect(project().clips.clip[field]).toBeNull();

        run({ type, clipId: 'clip', [field]: value });
        run({ type, clipId: 'clip', [field]: changed });
        expect(project().clips.clip[field]).toEqual(changed);
        run({ type, clipId: 'clip', [field]: null });
        expect(project().clips.clip[field]).toBeNull();

        store.undo();
        expect(project().clips.clip[field]).toEqual(changed);
        store.undo();
        expect(project().clips.clip[field]).toEqual(value);
      }
    );

    it.each([
      ['clip.setGate', { gate: { ...createGate(), hold: 600 } }, /gate.hold must be 0 to 500 ms/],
      ['clip.setGate', { gate: { ...createGate(), on: 1 } }, /gate.on must be true or false/],
      [
        'clip.setCompressor',
        { compressor: { ...createCompressor(), ratio: 0.5 } },
        /compressor.ratio must be 1 to 20 :1/
      ],
      [
        'clip.setCompressor',
        { compressor: { ...createCompressor(), place: 'last' } },
        /compressor.place must be afterEq or beforeEq/
      ],
      [
        'clip.setDeesser',
        { deesser: { ...createDeesser(), frequency: 500 } },
        /deesser.frequency must be 2000 to 12000 Hz/
      ]
    ])('%s refuses a value out of its range, and says why', (type, fields, message) => {
      expect(run({ type, clipId: 'clip', ...fields }).error).toMatch(message);
      expect(project().clips.clip).toMatchObject({ gate: null, compressor: null, deesser: null });
    });

    it('keeps only the slots’ own fields', () => {
      run({ type: 'clip.setGate', clipId: 'clip', gate: { ...createGate(), extra: 1 } });

      expect(project().clips.clip.gate).toEqual(createGate());
    });

    it('gives the pieces of a split, and a duplicate, the dynamics of the clip', () => {
      const slots = {
        gate: createGate(),
        compressor: createCompressor(),
        deesser: createDeesser()
      };
      run({ type: 'clip.setGate', clipId: 'clip', gate: slots.gate });
      run({ type: 'clip.setCompressor', clipId: 'clip', compressor: slots.compressor });
      run({ type: 'clip.setDeesser', clipId: 'clip', deesser: slots.deesser });
      run({ type: 'clip.duplicate', clipId: 'clip', id: 'copy' });
      run({ type: 'clip.split', clipId: 'clip', time: 8, ids: ['left', 'right'] });

      for (const id of ['left', 'right', 'copy']) {
        expect(project().clips[id]).toMatchObject(slots);
      }
    });

    it('adds a clip with the defaults of one taken from the library', () => {
      expect(project().clips.clip).toMatchObject({
        pitch: 0,
        gain: 1,
        pan: 0,
        muted: false,
        label: ''
      });
      expect(clipDuration(project().clips.clip)).toBe(15);
      expect(projectDuration(project())).toBe(20);
    });

    it('refuses a clip with an empty region or an unknown stretch', () => {
      const clip = { ...STRETCHED, id: 'other' };

      expect(
        run({ type: 'clip.add', clip: { ...clip, source: { start: 4, end: 4 } } }).error
      ).toMatch(/empty/);
      expect(run({ type: 'clip.add', clip: { ...clip, stretch: 1.234 } }).error).toMatch(
        /steps of 0.01/
      );
    });

    it('splits a stretched clip: each piece plays its part of the region', () => {
      run({ type: 'clip.split', clipId: 'clip', time: 8, ids: ['left', 'right'] });

      expect(project().clips.clip).toBeUndefined();
      expect(project().clips.left).toMatchObject({
        start: 5,
        source: { start: 10, end: 12 },
        fadeIn: 1,
        fadeOut: 0
      });
      expect(project().clips.right).toMatchObject({
        start: 8,
        source: { start: 12, end: 20 },
        fadeIn: 0,
        fadeOut: 2
      });
    });

    it('does not split too close to an end', () => {
      expect(run({ type: 'clip.split', clipId: 'clip', time: 5.05 }).ok).toBe(false);
    });

    it('cuts a stretch of time out of a clip', () => {
      run({ type: 'clip.cut', clipId: 'clip', from: 8, to: 11, ids: ['before', 'after'] });

      expect(project().clips.before).toMatchObject({ start: 5, source: { start: 10, end: 12 } });
      expect(project().clips.after).toMatchObject({ start: 11, source: { start: 14, end: 20 } });
    });

    it('drops the parts of a cut too short to keep', () => {
      run({ type: 'clip.cut', clipId: 'clip', from: 0, to: 19.95, ids: ['before', 'after'] });

      expect(project().clips).toEqual({});
    });

    it('copies a clip to the row below when it is free there', () => {
      run({ type: 'clip.duplicate', clipId: 'clip', id: 'copy' });

      expect(project().clips.copy).toMatchObject({
        rowId: 'row-2',
        start: 5,
        source: { start: 10, end: 20 }
      });
    });

    it('copies a clip to a new row below when the row below is taken, and undoes both', () => {
      run({ type: 'clip.add', clip: { ...STRETCHED, id: 'busy', rowId: 'row-2', start: 10 } });

      run({ type: 'clip.duplicate', clipId: 'clip', id: 'copy' });
      const rowId = project().clips.copy.rowId;

      expect(project().rows.map(row => row.id)).toEqual(['row-1', rowId, 'row-2']);
      store.undo();
      expect(project().rows.map(row => row.id)).toEqual(['row-1', 'row-2']);
    });

    it("puts a song's stems in place of its clip, each as the clip was; one undo brings it back", () => {
      const slots = {
        gate: createGate(),
        compressor: createCompressor(),
        deesser: createDeesser()
      };
      run({ type: 'clip.setGate', clipId: 'clip', gate: slots.gate });
      run({ type: 'clip.setPitch', clipId: 'clip', pitch: 2 });
      const before = project();

      const result = run({
        type: 'clip.toStems',
        clipId: 'clip',
        stems: [
          { audioId: 'vocals.wav', label: 'Song – Vocals' },
          { audioId: 'drums.wav', label: 'Song – Drums' }
        ],
        ids: ['vocals', 'drums'],
        rowIds: ['row-drums']
      });

      expect(result.ok).toBe(true);
      expect(project().clips.clip).toBeUndefined();
      expect(project().rows.map(row => row.id)).toEqual(['row-1', 'row-drums', 'row-2']);
      const kept = {
        start: 5,
        source: { start: 10, end: 20 },
        stretch: 1.5,
        pitch: 2,
        fadeIn: 1,
        fadeOut: 2,
        gate: slots.gate
      };
      expect(project().clips.vocals).toMatchObject({
        ...kept,
        rowId: 'row-1',
        audioId: 'vocals.wav',
        label: 'Song – Vocals'
      });
      expect(project().clips.drums).toMatchObject({
        ...kept,
        rowId: 'row-drums',
        audioId: 'drums.wav',
        label: 'Song – Drums'
      });

      store.undo();
      expect(project()).toEqual(before);
    });

    it('refuses stems for a clip that is not there, or without stems', () => {
      expect(
        run({ type: 'clip.toStems', clipId: 'nope', stems: [{ audioId: 'a.wav' }] }).error
      ).toMatch(/No clip/);
      expect(run({ type: 'clip.toStems', clipId: 'clip', stems: [] }).error).toMatch(
        /at least one/
      );
    });

    it('stretches a clip from its region and fits its fades to the new length', () => {
      run({ type: 'clip.setFades', clipId: 'clip', fadeIn: 3, fadeOut: 4 });

      run({ type: 'clip.setStretch', clipId: 'clip', stretch: 0.5 });

      expect(clipDuration(project().clips.clip)).toBe(5);
      expect(project().clips.clip).toMatchObject({
        source: { start: 10, end: 20 },
        fadeIn: 3,
        fadeOut: 2
      });
      store.undo();
      expect(project().clips.clip).toMatchObject({ stretch: 1.5, fadeIn: 3, fadeOut: 4 });
    });

    it('gives the fade being set only the room the other one leaves', () => {
      run({ type: 'clip.setFades', clipId: 'clip', fadeIn: 14 });

      expect(project().clips.clip).toMatchObject({ fadeIn: 13, fadeOut: 2 });
      expect(run({ type: 'clip.setFades', clipId: 'clip', fadeOutCurve: 'steep' }).error).toMatch(
        /linear, log or s/
      );
    });

    it('sets pitch, volume, pan, mute and name within their limits', () => {
      run({ type: 'clip.setPitch', clipId: 'clip', pitch: -3 });
      run({ type: 'clip.setGain', clipId: 'clip', gain: 0.5 });
      run({ type: 'clip.setPan', clipId: 'clip', pan: -1 });
      run({ type: 'clip.setMuted', clipId: 'clip', muted: true });
      run({ type: 'clip.rename', clipId: 'clip', label: 'Intro' });

      expect(project().clips.clip).toMatchObject({
        pitch: -3,
        gain: 0.5,
        pan: -1,
        muted: true,
        label: 'Intro'
      });
      // Up to +12 dB, linear
      expect(run({ type: 'clip.setGain', clipId: 'clip', gain: 10 ** (12 / 20) }).ok).toBe(true);
      expect(run({ type: 'clip.setGain', clipId: 'clip', gain: 2 }).ok).toBe(true);
      expect(run({ type: 'clip.setGain', clipId: 'clip', gain: 4 }).error).toMatch(
        /gain must be 0 to 3.981 \(\+12 dB\)/
      );
      expect(run({ type: 'clip.setGain', clipId: 'clip', gain: -0.1 }).ok).toBe(false);
    });

    it('moves a clip to another row', () => {
      run({ type: 'clip.move', clipId: 'clip', start: 0, rowId: 'row-2' });

      expect(project().clips.clip).toMatchObject({ start: 0, rowId: 'row-2' });
    });
  });

  describe('rows', () => {
    it('removes only an empty row', () => {
      expect(run({ type: 'row.remove', rowId: 'row-1' }).error).toMatch(/has clips/);

      run({ type: 'row.remove', rowId: 'row-2' });
      expect(project().rows).toEqual([{ id: 'row-1' }]);
      store.undo();
      expect(project().rows).toEqual([{ id: 'row-1' }, { id: 'row-2' }]);
    });

    it('adds and moves rows', () => {
      run({ type: 'row.add', id: 'row-0', index: 0 });
      run({ type: 'row.move', rowId: 'row-0', index: 2 });

      expect(project().rows.map(row => row.id)).toEqual(['row-1', 'row-2', 'row-0']);
    });
  });

  describe('markers', () => {
    it('adds markers in time order, never two at the same place', () => {
      run({ type: 'marker.add', marker: { id: 'b', time: 9 } });
      run({ type: 'marker.add', marker: { id: 'a', time: 3, label: 'Verse' } });

      expect(project().markers.map(marker => marker.id)).toEqual(['a', 'b']);
      expect(run({ type: 'marker.add', marker: { time: 9.05 } }).error).toMatch(/already/);
    });

    it('replaces the scenes of an earlier detection and keeps markers placed by hand', () => {
      run({ type: 'marker.add', marker: { id: 'mine', time: 8 } });
      run({ type: 'marker.setScenes', scenes: [{ time: 2 }, { time: 4 }] });

      run({ type: 'marker.setScenes', scenes: [{ time: 6 }, { time: 8.02 }] });

      expect(project().markers.map(({ time, type, label }) => [time, type, label])).toEqual([
        [6, 'scene', 'Scene Cut @0:06'],
        [8, 'user', '']
      ]);
      store.undo();
      expect(project().markers.map(marker => marker.time)).toEqual([2, 4, 8]);
    });

    it('moves, renames and removes a marker', () => {
      run({ type: 'marker.add', marker: { id: 'm', time: 1 } });
      run({ type: 'marker.move', markerId: 'm', time: 2 });
      run({ type: 'marker.rename', markerId: 'm', label: 'Drop' });

      expect(project().markers).toEqual([{ id: 'm', time: 2, label: 'Drop', type: 'user' }]);
      run({ type: 'marker.remove', markerId: 'm' });
      expect(project().markers).toEqual([]);
    });
  });

  describe('project', () => {
    it('sets the tempo and the video, and undoes them', () => {
      run({ type: 'project.setBpm', bpm: 90 });
      run({ type: 'project.setVideo', video: { duration: 60, displayAspectRatio: '16:9' } });

      expect(projectDuration(project())).toBe(60);
      run({ type: 'project.clearVideo' });
      expect(project().video).toBeNull();
      store.undo();
      store.undo();
      store.undo();
      expect(project()).toMatchObject({ bpm: 120, video: null });
    });

    it('turns the edge fades off and on again, undoably, and refuses what is not a switch', () => {
      expect(project().edgeFades).toBe(true);

      run({ type: 'project.setEdgeFades', enabled: false });
      expect(project().edgeFades).toBe(false);
      store.undo();
      expect(project().edgeFades).toBe(true);

      expect(run({ type: 'project.setEdgeFades', enabled: 'no' })).toEqual({
        ok: false,
        error: 'project.setEdgeFades: enabled must be true or false'
      });
      expect(describeCommands().map(command => command.type)).toContain('project.setEdgeFades');
    });
  });

  it('describes every command callers can use, with a JSON Schema of its arguments', () => {
    const described = describeCommands();
    const types = described.map(command => command.type);

    expect(types).toContain('clip.split');
    expect(types).not.toContain('clip.restore');
    // The video's facts come from its file, not from a caller
    expect(types).not.toContain('project.setVideo');

    for (const { type, description, schema } of described) {
      expect(description, type).toBeTruthy();
      expect(schema, type).toMatchObject({ type: 'object', additionalProperties: false });
      // Every required argument is described
      expect(
        schema.required.every(key => key in schema.properties),
        type
      ).toBe(true);
    }

    expect(described.find(command => command.type === 'clip.split').schema.required).toEqual([
      'clipId',
      'time'
    ]);
  });
});
