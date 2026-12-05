import { describe, it, expect } from 'vitest';
import { createProject, createProjectStore } from '..';
import { MASTER } from '../buses';
import { mix } from '../mix';
import { stemMix, stemsOf } from '../mixStems';
import { LABEL } from '../../config/constants';

/**
 * Kick → Drums → Music → Master; Keys → Music; Vox → Master with a send to Verb (a return) and
 * a compressor; Guitar → Vox and straight to Master by a send; Click straight to Master; FX, fed
 * by nothing
 */
function project(edits = []) {
  const store = createProjectStore({ ...createProject(), rows: [{ id: 'r' }] });
  const run = command => {
    const result = store.execute(command);
    if (!result.ok) throw new Error(result.error);
  };
  const bus = (id, fields = {}) => ({
    type: 'bus.add',
    bus: { id, name: id.toUpperCase(), ...fields }
  });
  run(bus('music'));
  run(bus('drums', { output: 'music' }));
  run(bus('vox'));
  run(bus('verb', { kind: 'return' }));
  run(bus('fx'));
  run({ type: 'bus.addInsert', busId: 'vox', insert: { id: 'c', type: 'compressor' } });
  run({ type: 'bus.setSend', busId: 'vox', to: 'verb', gain: -6 });
  for (const [id, output] of [
    ['kick', 'drums'],
    ['keys', 'music'],
    ['voice', 'vox'],
    ['guitar', 'vox'],
    ['click', MASTER]
  ]) {
    run({
      type: 'clip.add',
      clip: { id, rowId: 'r', audioId: id, start: 0, source: { start: 0, end: 1 } }
    });
    run({ type: 'clip.setOutput', clipId: id, output });
  }
  run({ type: 'clip.setSend', clipId: 'guitar', to: MASTER, gain: -12 });
  edits.forEach(run);
  return store.getProject();
}

/** The routes of a stem's mix, as `from → to` */
const routes = played => [
  ...Object.entries(played.clips).flatMap(([id, clip]) => [
    `${id} → ${clip.output}`,
    ...clip.sends.map(send => `${id} ⇢ ${send.to}`)
  ]),
  ...Object.entries(played.buses).flatMap(([id, bus]) => [
    ...(bus.output === null ? [] : [`${id} → ${bus.output}`]),
    ...bus.sends.map(send => `${id} ⇢ ${send.to}`)
  ])
];

describe("a mix's stems", () => {
  it('is a stem for each bus that reaches Master, in the Mixer order, and Direct last', () => {
    expect(stemsOf(mix(project()))).toEqual([
      { bus: 'music', name: 'MUSIC' },
      { bus: 'vox', name: 'VOX' },
      { bus: 'verb', name: 'VERB' },
      { bus: null, name: LABEL.DIRECT_STEM }
    ]);
  });

  it('has none for a bus muted, left out by a solo or fed by nothing; a send to Master makes one', () => {
    const muted = mix(project([{ type: 'bus.setMuted', busId: 'vox', muted: true }]));
    expect(stemsOf(muted).map(stem => stem.bus)).toEqual(['music', null]);

    // Soloed, Music alone: Verb is heard (solo-safe), but Vox sends it nothing now
    expect(stemsOf(mix(project(), { solo: ['music'] })).map(stem => stem.bus)).toEqual(['music']);

    // Drums reaches Master by a send too: its own stem; muted, its pre-fader send still plays
    const sending = project([
      { type: 'bus.setSend', busId: 'drums', to: MASTER, gain: -6, pre: true },
      { type: 'bus.setMuted', busId: 'drums', muted: true }
    ]);
    expect(stemsOf(mix(sending)).map(stem => stem.bus)).toEqual([
      'music',
      'drums',
      'vox',
      'verb',
      null
    ]);
  });

  it('has no Direct when no clip goes straight to Master', () => {
    const routed = project([
      { type: 'clip.setOutput', clipId: 'click', output: 'music' },
      { type: 'clip.setSend', clipId: 'guitar', to: MASTER, gain: null }
    ]);
    expect(stemsOf(mix(routed)).map(stem => stem.bus)).toEqual(['music', 'vox', 'verb']);
  });
});

describe("a stem's mix", () => {
  const full = mix(project());
  const sink = 'stem-sink';

  it('keeps what feeds the bus, and sends every other route into Master to a bus never heard', () => {
    const vox = stemMix(full, { bus: 'vox', name: 'VOX' });

    expect(Object.keys(vox.clips).sort()).toEqual(['guitar', 'voice']);
    expect(routes(vox).sort()).toEqual(
      [
        'guitar → vox',
        'voice → vox',
        'music → stem-sink',
        'drums → stem-sink',
        'vox → master',
        'verb → stem-sink',
        'fx → stem-sink',
        `${sink} → master`
      ].sort()
    );
    expect(vox.buses[sink]).toMatchObject({ heard: false, gain: 0, muted: true, inserts: [] });
    expect(vox.busOrder).toEqual([...full.busOrder.filter(id => id !== MASTER), sink, MASTER]);
    // Its effects and fader as in the mix
    expect(vox.buses.vox.inserts).toBe(full.buses.vox.inserts);
  });

  it("feeds a return as the mix does, from every bus's and clip's send to it", () => {
    const verb = stemMix(full, { bus: 'verb', name: 'VERB' });

    expect(Object.keys(verb.clips).sort()).toEqual(['guitar', 'voice']);
    expect(routes(verb)).toContain('vox ⇢ verb');
    expect(routes(verb)).toContain('vox → stem-sink');
    expect(routes(verb)).toContain('verb → master');
  });

  it("is, for Direct, the clips' routes straight into Master alone", () => {
    const direct = stemMix(full, { bus: null, name: LABEL.DIRECT_STEM });

    expect(
      routes(direct).filter(route => route.startsWith('click') || route.startsWith('guitar'))
    ).toEqual(['guitar → stem-sink', 'guitar ⇢ master', 'click → master']);
    expect(Object.keys(direct.clips).sort()).toEqual(['click', 'guitar']);
    expect(routes(direct).filter(route => route.endsWith('→ master'))).toEqual([
      'click → master',
      `${sink} → master`
    ]);
  });

  it("passes the stem through a transparent Master, or Master's own chain alone", () => {
    const master = full.buses[MASTER];

    expect(stemMix(full, { bus: 'music', name: 'MUSIC' }).buses[MASTER]).toEqual({
      ...master,
      gain: 1,
      pan: 0,
      muted: false,
      inserts: []
    });
    expect(
      stemMix(full, { bus: 'music', name: 'MUSIC' }, { masterChain: true }).buses[MASTER]
    ).toBe(master);
  });

  it('keeps a bus muted, with its pre-fader sends, and a bus called like the sink apart', () => {
    const named = mix(
      project([
        { type: 'bus.add', bus: { id: sink, name: 'Sink' } },
        { type: 'bus.setMuted', busId: 'vox', muted: true },
        { type: 'bus.setSend', busId: 'vox', to: 'verb', gain: -6, pre: true }
      ])
    );
    const verb = stemMix(named, { bus: 'verb', name: 'VERB' });

    expect(verb.buses[`${sink}_`]).toMatchObject({ heard: false });
    expect(verb.buses.vox).toMatchObject({ muted: true, output: `${sink}_` });
    expect(verb.buses.vox.sends).toEqual([{ to: 'verb', gain: -6, pre: true }]);
  });
});
