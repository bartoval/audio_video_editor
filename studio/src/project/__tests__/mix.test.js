import { describe, it, expect } from 'vitest';
import { clipMix, mix, MASTER } from '../mix';
import { createMaster } from '../buses';
import { createClip, createProject } from '../model';
import { createEq } from '../eq';
import { createCompressor, createDeesser, createGate } from '../dynamics';
import { renderId } from '../../lib/audio/renderId';

const clip = (fields = {}) =>
  createClip({
    id: 'a',
    rowId: 'r',
    audioId: 'song.wav',
    start: 5,
    source: { start: 10, end: 20 },
    ...fields
  });

const projectWith = clips => ({
  ...createProject(),
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(clips.map(item => [item.id, item]))
});

describe('mix', () => {
  it('plays an unstretched clip as a window of its whole file', () => {
    const { key, source, clip: played } = clipMix(clip({ gain: 0.8, pan: -0.5 }));

    expect(key).toBe('song.wav');
    expect(source).toEqual({ audioId: 'song.wav', region: null, stretch: 1, pitch: 0 });
    expect(played).toMatchObject({
      source: 'song.wav',
      start: 5,
      offset: 10,
      duration: 10,
      gain: 0.8,
      pan: -0.5,
      muted: false,
      inserts: [],
      output: MASTER
    });
  });

  it('plays a stretched or pitched clip as its render of the region, from its start', () => {
    const { key, source, clip: played } = clipMix(clip({ stretch: 1.5, pitch: 2 }));

    expect(key).toBe(renderId({ audioId: 'song.wav', start: 10, end: 20, stretch: 1.5, pitch: 2 }));
    expect(source).toEqual({
      audioId: 'song.wav',
      region: { start: 10, end: 20 },
      stretch: 1.5,
      pitch: 2
    });
    expect(played).toMatchObject({ source: key, offset: 0, duration: 15 });
  });

  it('plays the slots in signal order: gate, EQ, compressor, de-esser', () => {
    const [gate, eq, compressor, deesser] = [
      createGate(),
      createEq(),
      createCompressor(),
      createDeesser()
    ];
    const types = fields => clipMix(clip(fields)).clip.inserts.map(insert => insert.type);

    expect(types({ gate, eq, compressor, deesser })).toEqual([
      'gate',
      'eq',
      'compressor',
      'deesser'
    ]);
    expect(types({ gate, eq, compressor: { ...compressor, place: 'beforeEq' }, deesser })).toEqual([
      'gate',
      'compressor',
      'eq',
      'deesser'
    ]);
    // A slot that is off is not played; the EQ keeps its own switch
    expect(
      types({ gate: { ...gate, on: false }, eq: { ...eq, on: false }, compressor, deesser: null })
    ).toEqual(['eq', 'compressor']);
    expect(clipMix(clip({ compressor })).clip.inserts).toEqual([
      { id: 'compressor', type: 'compressor', params: compressor }
    ]);
  });

  it("keeps the project's EQ as an insert, and the fades", () => {
    const eq = createEq();
    const { clip: played } = clipMix(
      clip({ eq, fadeIn: 1, fadeOut: 2, fadeInCurve: 'linear', fadeOutCurve: 's' })
    );

    expect(played.inserts).toEqual([{ id: 'eq', type: 'eq', params: eq }]);
    expect(played.fades).toEqual({ in: 1, out: 2, inCurve: 'linear', outCurve: 's' });
  });

  it('shares a source between clips that play the same audio, with the master bus', () => {
    const result = mix(projectWith([clip(), clip({ id: 'b', start: 30 })]));

    expect(Object.keys(result.sources)).toEqual(['song.wav']);
    expect(Object.keys(result.clips)).toEqual(['a', 'b']);
    expect(result.buses[MASTER]).toMatchObject({
      gain: 1,
      pan: 0,
      muted: false,
      output: null,
      sends: [],
      inserts: createMaster().inserts.map(({ id, type, ...params }) => ({ id, type, params }))
    });
    expect(result.version).toBe(1);
  });

  it('keeps the entry of a clip that did not change, so the engine compares by reference', () => {
    const unchanged = clip();
    const first = mix(projectWith([unchanged, clip({ id: 'b' })]));
    const second = mix(projectWith([unchanged, clip({ id: 'b', gain: 0.5 })]));

    expect(second.clips.a).toBe(first.clips.a);
    expect(second.clips.b).not.toBe(first.clips.b);
  });

  it('carries the edge fades of the project: 4 ms, or none when it turns them off', () => {
    expect(mix(projectWith([clip()])).edgeFade).toBe(0.004);
    expect(mix({ ...projectWith([clip()]), edgeFades: false }).edgeFade).toBe(0);
  });

  it('is plain data', () => {
    const result = mix(projectWith([clip({ eq: createEq(), stretch: 1.2 })]));

    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});
