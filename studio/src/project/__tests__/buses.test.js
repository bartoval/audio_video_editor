import { describe, it, expect, beforeEach } from 'vitest';
import { createProject, createProjectStore } from '..';
import { MASTER, createBus, createMaster, findLoop, processingOrder, soloed } from '../buses';
import { createClip, LIMITS } from '../model';
import { migrateProject } from '../migrate';
import { mix } from '../mix';

/** Buses by id, each going to `output` and sending to `sends` (post-fader) */
const graph = routes => [
  ...Object.entries(routes).map(([id, { output = MASTER, sends = [], kind = 'bus' }]) =>
    createBus({
      id,
      name: id.toUpperCase(),
      kind,
      output,
      sends: sends.map(to => ({ to, gain: -6, pre: false }))
    })
  ),
  createMaster()
];

describe('routing', () => {
  it('finds a route that comes back where it started, through outputs and sends', () => {
    expect(findLoop(graph({ a: {}, b: { output: 'a' } }))).toBeNull();
    expect(findLoop(graph({ a: { output: 'b' }, b: { output: 'a' } }))).toEqual(['a', 'b', 'a']);
    expect(
      findLoop(graph({ a: { sends: ['c'] }, b: { output: 'a' }, c: { output: 'b' } }))
    ).toEqual(['a', 'c', 'b', 'a']);
  });

  it('mixes each bus after every bus going into it, ties by id, Master last', () => {
    const buses = graph({
      drums: { output: 'group' },
      bass: { output: 'group', sends: ['verb'] },
      group: {},
      verb: { kind: 'return' },
      vocals: { sends: ['verb'] }
    });

    expect(processingOrder(buses)).toEqual(['bass', 'drums', 'group', 'vocals', 'verb', MASTER]);
  });
});

describe('solo', () => {
  // Clips: k1 → kick → drums → Master; v1 → vocals → Master, sending to verb (a return);
  // g1 → Master; e1 → fx (a bus, not a return) → Master
  const project = {
    buses: graph({
      kick: { output: 'drums' },
      drums: {},
      vocals: { sends: ['verb'] },
      verb: { kind: 'return' },
      fx: {}
    }),
    clips: {
      k1: createClip({
        id: 'k1',
        rowId: 'r',
        audioId: 'a',
        source: { start: 0, end: 1 },
        output: 'kick'
      }),
      v1: createClip({
        id: 'v1',
        rowId: 'r',
        audioId: 'a',
        source: { start: 0, end: 1 },
        output: 'vocals'
      }),
      g1: createClip({ id: 'g1', rowId: 'r', audioId: 'a', source: { start: 0, end: 1 } }),
      e1: createClip({
        id: 'e1',
        rowId: 'r',
        audioId: 'a',
        source: { start: 0, end: 1 },
        output: 'fx',
        sends: [{ to: 'drums', gain: -12 }]
      })
    }
  };
  const heard = solo => {
    const result = soloed(project, solo);
    return result && { buses: [...result.buses].sort(), clips: [...result.clips].sort() };
  };

  it('leaves everything as it is with nothing soloed', () => {
    expect(heard([])).toBeNull();
    expect(heard(['gone'])).toBeNull();
  });

  it('hears a soloed bus, what feeds it and what it feeds, and the returns', () => {
    // e1 feeds drums by a send: it is heard there, not through its own bus (fx)
    expect(heard(['drums'])).toEqual({
      buses: ['drums', 'kick', MASTER, 'verb'],
      clips: ['e1', 'k1']
    });
    expect(heard(['kick'])).toEqual({ buses: ['drums', 'kick', MASTER, 'verb'], clips: ['k1'] });
  });

  it('hears what sends to a soloed return', () => {
    expect(heard(['verb'])).toEqual({ buses: [MASTER, 'verb', 'vocals'], clips: ['v1'] });
  });

  it('hears every soloed bus at once', () => {
    expect(heard(['kick', 'vocals'])).toEqual({
      buses: ['drums', 'kick', MASTER, 'verb', 'vocals'],
      clips: ['k1', 'v1']
    });
  });

  it('silences in the mix what the solo leaves unheard, the clips going straight to Master too', () => {
    const played = mix({ ...createProject(), ...project }, { solo: ['vocals'] });

    expect(
      Object.fromEntries(Object.entries(played.clips).map(([id, clip]) => [id, clip.muted]))
    ).toEqual({ k1: true, v1: false, g1: true, e1: true });
    // A solo is no mute: the buses it leaves out are not heard, their own mutes stay as they are
    expect(
      Object.fromEntries(
        Object.entries(played.buses).map(([id, bus]) => [id, [bus.muted, bus.heard]])
      )
    ).toEqual({
      kick: [false, false],
      drums: [false, false],
      vocals: [false, true],
      verb: [false, true],
      fx: [false, false],
      [MASTER]: [false, true]
    });
    // The same entries while the solo lasts: the engine compares them by reference
    expect(mix({ ...createProject(), ...project }, { solo: ['vocals'] }).clips.k1).toBe(
      played.clips.k1
    );
  });
});

describe('mute and solo, for sends', () => {
  // a and b each go to Master and send to verb before their fader
  const project = muted => ({
    ...createProject(),
    buses: [
      createBus({ id: 'a', name: 'A' }),
      createBus({ id: 'b', name: 'B', muted, sends: [{ to: 'verb', gain: -6, pre: true }] }),
      createBus({ id: 'verb', name: 'Verb', kind: 'return' }),
      createMaster()
    ],
    clips: {
      a1: createClip({
        id: 'a1',
        rowId: 'r',
        audioId: 'x',
        source: { start: 0, end: 1 },
        output: 'a'
      }),
      b1: createClip({
        id: 'b1',
        rowId: 'r',
        audioId: 'x',
        source: { start: 0, end: 1 },
        output: 'b'
      })
    }
  });

  it("keeps a muted bus's pre-fader sends playing", () => {
    const { buses } = mix(project(true));

    expect(buses.b).toMatchObject({ muted: true, fed: true, heard: true });
    expect(buses.verb).toMatchObject({ fed: true, heard: true });
  });

  it('lets nothing of a bus a solo leaves out reach a return: no leak through pre-fader sends', () => {
    const { buses, clips } = mix(project(false), { solo: ['a'] });

    expect(buses.b).toMatchObject({ muted: false, heard: false });
    expect(clips.b1.muted).toBe(true);
    // The return stays heard, solo-safe, and nothing reaches it
    expect(buses.verb).toMatchObject({ fed: false, heard: true });
  });
});

describe('the mix of buses', () => {
  const base = () => ({ ...createProject(), rows: [{ id: 'r' }] });
  const clip = (id, fields = {}) =>
    createClip({ id, rowId: 'r', audioId: 'a', source: { start: 0, end: 1 }, ...fields });

  it("plays a new project's Master as nothing: its EQ, compressor and limiter all off", () => {
    const { buses, busOrder } = mix(base());

    expect(busOrder).toEqual([MASTER]);
    expect(buses[MASTER]).toMatchObject({
      kind: 'master',
      gain: 1,
      pan: 0,
      muted: false,
      output: null
    });
    expect(buses[MASTER].inserts.map(({ type, params }) => [type, params.on])).toEqual([
      ['eq', false],
      ['compressor', false],
      ['limiter', false]
    ]);
    expect(buses[MASTER].inserts[2].params).toEqual({
      on: false,
      gain: 0,
      ceiling: -1,
      release: 100
    });
  });

  it('marks a bus nothing feeds, and one whose sound cannot reach the speakers', () => {
    const project = {
      ...base(),
      buses: [
        createBus({ id: 'empty', name: 'Empty' }),
        createBus({ id: 'into-muted', name: 'Into muted', output: 'muted' }),
        createBus({
          id: 'muted',
          name: 'Muted',
          muted: true,
          sends: [{ to: 'verb', gain: -6, pre: true }]
        }),
        createBus({ id: 'verb', name: 'Verb', kind: 'return' }),
        createBus({ id: 'dead', name: 'Dead', muted: true }),
        createBus({ id: 'into-dead', name: 'Into dead', output: 'dead' }),
        createMaster()
      ],
      clips: { a: clip('a', { output: 'into-muted' }), b: clip('b', { output: 'into-dead' }) }
    };
    const { buses } = mix(project);
    const flags = id => [buses[id].fed, buses[id].heard];

    expect(flags('empty')).toEqual([false, true]);
    // A muted bus still feeds its pre-fader sends
    expect(flags('into-muted')).toEqual([true, true]);
    expect(flags('muted')).toEqual([true, true]);
    expect(flags('verb')).toEqual([true, true]);
    // One with none: what goes into it is lost
    expect(flags('into-dead')).toEqual([true, false]);
    expect(flags('dead')).toEqual([true, false]);
    expect(flags(MASTER)).toEqual([true, true]);
  });

  it("carries a clip's output and sends, and a bus's effects with their switches", () => {
    const project = {
      ...base(),
      buses: [
        createBus({
          id: 'drums',
          name: 'Drums',
          inserts: [
            {
              id: 'c',
              type: 'compressor',
              on: true,
              threshold: -20,
              ratio: 4,
              attack: 10,
              release: 100,
              knee: 6,
              makeup: 2
            }
          ]
        }),
        createMaster()
      ],
      clips: { a: clip('a', { output: 'drums', sends: [{ to: MASTER, gain: -3 }] }) }
    };
    const played = mix(project);

    expect(played.clips.a).toMatchObject({ output: 'drums', sends: [{ to: MASTER, gain: -3 }] });
    expect(played.buses.drums.inserts).toEqual([
      {
        id: 'c',
        type: 'compressor',
        params: { on: true, threshold: -20, ratio: 4, attack: 10, release: 100, knee: 6, makeup: 2 }
      }
    ]);
    expect(played.busOrder).toEqual(['drums', MASTER]);
  });
});

describe('migration', () => {
  it('gives a project of version 6 a transparent Master, and sends every clip to it', () => {
    const saved = {
      version: 6,
      rows: [{ id: 'r' }],
      clips: { a: { id: 'a', rowId: 'r', audioId: 'x', start: 0, source: { start: 0, end: 1 } } },
      markers: []
    };
    const { project } = migrateProject(saved);

    expect(project.buses).toEqual([createMaster()]);
    expect(project.clips.a).toMatchObject({ output: MASTER, sends: [] });
  });

  it('keeps the buses of version 7', () => {
    const buses = [createBus({ id: 'b', name: 'B' }), createMaster()];
    const saved = { ...createProject(), buses };

    expect(migrateProject(saved).project.buses).toBe(buses);
  });
});

describe('bus commands', () => {
  let store;
  const project = () => store.getProject();
  const run = command => store.execute(command);
  const bus = id => project().buses.find(each => each.id === id);
  const ids = () => project().buses.map(each => each.id);
  const addClip = (id, fields = {}) =>
    run({
      type: 'clip.add',
      clip: { id, rowId: 'r', audioId: 'a.wav', start: 0, source: { start: 0, end: 4 }, ...fields }
    });

  beforeEach(() => {
    store = createProjectStore({ ...createProject(), rows: [{ id: 'r' }] });
  });

  /** Each step undone brings the project back as it was before it */
  const undoes = steps => {
    for (const step of steps) {
      const before = project();
      expect(run(step)).toEqual({ ok: true });
      store.undo();
      expect(project()).toEqual(before);
      store.redo();
    }
  };

  it('adds buses before the returns and returns before Master, going to Master', () => {
    run({ type: 'bus.add', bus: { id: 'verb', name: 'Verb', kind: 'return' } });
    run({ type: 'bus.add', bus: { id: 'drums', name: 'Drums', kind: 'bus' } });

    expect(ids()).toEqual(['drums', 'verb', MASTER]);
    expect(bus('drums')).toEqual(createBus({ id: 'drums', name: 'Drums' }));
    store.undo();
    expect(ids()).toEqual(['verb', MASTER]);
  });

  it('refuses a bus it cannot hold, and says why', () => {
    const add = fields =>
      run({ type: 'bus.add', bus: { id: 'b', name: 'B', kind: 'bus', ...fields } }).error;

    expect(add({ kind: 'master' })).toMatch(/kind must be bus or return/);
    expect(add({ output: 'nowhere' })).toMatch(/No bus with id "nowhere"/);
    expect(add({ name: ' ' })).toMatch(/name/);
    expect(add({ gain: 5 })).toMatch(/gain must be 0 to 3.981/);
    expect(
      add({ inserts: [{ type: 'limiter', on: true, gain: 0, ceiling: -1, release: 100 }] })
    ).toMatch(/Only Master has a limiter/);
    expect(
      run({ type: 'bus.add', bus: { name: 'B', kind: 'bus' }, index: ids().length }).error
    ).toMatch(/Master stays last/);
  });

  it(`holds at most ${LIMITS.MAX_BUSES} buses, Master included`, () => {
    for (let i = 1; i < LIMITS.MAX_BUSES; i++) {
      expect(run({ type: 'bus.add', bus: { name: `B${i}`, kind: 'bus' } }).ok).toBe(true);
    }
    expect(run({ type: 'bus.add', bus: { name: 'One more', kind: 'bus' } }).error).toMatch(
      /At most 64 buses/
    );
  });

  it('removes a bus: what went to it goes where it went, sends to it go; one undo step', () => {
    run({ type: 'bus.add', bus: { id: 'group', name: 'Group', kind: 'bus' } });
    run({ type: 'bus.add', bus: { id: 'drums', name: 'Drums', kind: 'bus', output: 'group' } });
    run({ type: 'bus.add', bus: { id: 'verb', name: 'Verb', kind: 'return' } });
    run({ type: 'bus.add', bus: { id: 'kick', name: 'Kick', kind: 'bus', output: 'drums' } });
    run({ type: 'bus.setSend', busId: 'kick', to: 'drums', gain: -6, pre: true });
    run({ type: 'bus.setSend', busId: 'kick', to: 'verb', gain: -6 });
    addClip('a', { output: 'drums', sends: [{ to: 'verb', gain: -10 }] });
    addClip('b', { sends: [{ to: 'drums', gain: -10 }] });
    const before = project();

    run({ type: 'bus.remove', busId: 'drums' });

    expect(ids()).toEqual(['group', 'kick', 'verb', MASTER]);
    expect(bus('kick')).toMatchObject({
      output: 'group',
      sends: [{ to: 'verb', gain: -6, pre: false }]
    });
    expect(project().clips.a).toMatchObject({
      output: 'group',
      sends: [{ to: 'verb', gain: -10 }]
    });
    expect(project().clips.b).toMatchObject({ output: MASTER, sends: [] });
    store.undo();
    expect(project()).toEqual(before);
  });

  it('keeps Master: it cannot be removed, moved, routed or given sends', () => {
    run({ type: 'bus.add', bus: { id: 'b', name: 'B', kind: 'bus' } });

    expect(run({ type: 'bus.remove', busId: MASTER }).error).toMatch(/Master is always there/);
    expect(run({ type: 'bus.move', busId: MASTER, index: 0 }).error).toMatch(
      /Master is always there/
    );
    expect(run({ type: 'bus.move', busId: 'b', index: 1 }).error).toMatch(/Master stays last/);
    expect(run({ type: 'bus.setOutput', busId: MASTER, output: 'b' }).error).toMatch(/speakers/);
    expect(run({ type: 'bus.setSend', busId: MASTER, to: 'b', gain: -6 }).error).toMatch(
      /loop: Master → B → Master/
    );
  });

  it('refuses every route that would loop, through outputs and sends', () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    run({ type: 'bus.add', bus: { id: 'b', name: 'B', kind: 'bus', output: 'a' } });
    run({ type: 'bus.add', bus: { id: 'c', name: 'C', kind: 'return' } });
    run({ type: 'bus.setSend', busId: 'a', to: 'c', gain: -6 });

    expect(run({ type: 'bus.setOutput', busId: 'a', output: 'a' }).error).toMatch(
      /cannot go to itself/
    );
    expect(run({ type: 'bus.setOutput', busId: 'a', output: 'b' }).error).toMatch(
      /loop: A → B → A/
    );
    expect(run({ type: 'bus.setOutput', busId: 'c', output: 'b' }).error).toMatch(
      /loop: C → B → A → C/
    );
    expect(run({ type: 'bus.setSend', busId: 'c', to: 'a', gain: 0 }).error).toMatch(/loop/);
    expect(run({ type: 'bus.setSend', busId: 'a', to: 'a', gain: 0 }).error).toMatch(/itself/);
    expect(run({ type: 'bus.setOutput', busId: 'b', output: 'c' }).ok).toBe(true);
  });

  it("turns Master's fader down only: it comes after its limiter", () => {
    expect(run({ type: 'bus.setGain', busId: MASTER, gain: 1.5 }).error).toMatch(
      /Master's gain must be 0 to 1/
    );
    expect(run({ type: 'bus.setGain', busId: MASTER, gain: 0.5 }).ok).toBe(true);
    expect(run({ type: 'bus.add', bus: { name: 'Loud', kind: 'bus', gain: 3 } }).ok).toBe(true);
  });

  it("sets a bus's name, fader, pan, mute, output and place; each undone", () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    run({ type: 'bus.add', bus: { id: 'b', name: 'B', kind: 'bus' } });
    undoes([
      { type: 'bus.rename', busId: 'a', name: 'Drums' },
      { type: 'bus.setGain', busId: 'a', gain: 0.5 },
      { type: 'bus.setPan', busId: 'a', pan: -0.3 },
      { type: 'bus.setMuted', busId: 'a', muted: true },
      { type: 'bus.setOutput', busId: 'b', output: 'a' },
      { type: 'bus.move', busId: 'b', index: 0 },
      { type: 'bus.setGain', busId: MASTER, gain: 0.8 }
    ]);

    expect(bus('a')).toMatchObject({ name: 'Drums', gain: 0.5, pan: -0.3, muted: true });
    expect(ids()).toEqual(['b', 'a', MASTER]);
    expect(run({ type: 'bus.setPan', busId: 'a', pan: 2 }).error).toMatch(/pan must be/);
    expect(run({ type: 'bus.rename', busId: 'nope', name: 'X' }).error).toMatch(/No bus/);
  });

  it('shows what a bus carries by its icon, or its own icon without one; each undone', () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus', icon: 'drums' } });
    expect(bus('a').icon).toBe('drums');

    undoes([{ type: 'bus.setIcon', busId: 'a', icon: 'voice' }]);
    expect(bus('a').icon).toBe('voice');
    // None: the bus's own icon again
    run({ type: 'bus.setIcon', busId: 'a' });
    expect(bus('a')).not.toHaveProperty('icon');
    expect(run({ type: 'bus.setIcon', busId: 'a', icon: 'tuba' }).error).toMatch(/icon/);
  });

  it("adds, sets, moves and removes a bus's effects; each undone", () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    // A type alone takes that effect's defaults; the id stays the same on a redo
    run({ type: 'bus.addInsert', busId: 'a', insert: { type: 'compressor' } });
    const [compressor] = bus('a').inserts;
    store.undo();
    store.redo();
    expect(bus('a').inserts).toEqual([compressor]);
    expect(compressor).toMatchObject({ type: 'compressor', on: true, threshold: -18, ratio: 3 });
    expect(compressor).not.toHaveProperty('place');

    undoes([
      { type: 'bus.addInsert', busId: 'a', insert: { id: 'g', type: 'gate' }, index: 0 },
      { type: 'bus.setInsert', busId: 'a', insertId: 'g', values: { on: false, threshold: -30 } },
      { type: 'bus.moveInsert', busId: 'a', insertId: 'g', index: 1 },
      { type: 'bus.removeInsert', busId: 'a', insertId: compressor.id }
    ]);

    expect(bus('a').inserts).toEqual([
      expect.objectContaining({ id: 'g', type: 'gate', on: false, threshold: -30 })
    ]);
    expect(
      run({ type: 'bus.setInsert', busId: 'a', insertId: 'g', values: { threshold: 10 } }).error
    ).toMatch(/gate.threshold must be -80 to 0 dB/);
    expect(
      run({ type: 'bus.setInsert', busId: 'a', insertId: 'g', values: { type: 'eq' } }).error
    ).toMatch(/without its id or type/);
  });

  it("keeps Master's limiter last: it cannot move or go, and new effects go before it", () => {
    run({ type: 'bus.addInsert', busId: MASTER, insert: { id: 'g', type: 'gate' } });

    expect(bus(MASTER).inserts.map(insert => insert.id)).toEqual([
      'master-eq',
      'master-compressor',
      'g',
      'master-limiter'
    ]);
    expect(
      run({ type: 'bus.addInsert', busId: MASTER, insert: { type: 'gate' }, index: 4 }).error
    ).toMatch(/index must be 0 to 3/);
    expect(
      run({ type: 'bus.moveInsert', busId: MASTER, insertId: 'master-limiter', index: 0 }).error
    ).toMatch(/stays last/);
    expect(run({ type: 'bus.moveInsert', busId: MASTER, insertId: 'g', index: 3 }).error).toMatch(
      /index must be 0 to 2/
    );
    expect(
      run({ type: 'bus.removeInsert', busId: MASTER, insertId: 'master-limiter' }).error
    ).toMatch(/limiter stays/);
    expect(
      run({ type: 'bus.addInsert', busId: MASTER, insert: { type: 'limiter' } }).error
    ).toMatch(/Only Master has a limiter/);
    undoes([
      {
        type: 'bus.setInsert',
        busId: MASTER,
        insertId: 'master-limiter',
        values: { on: true, ceiling: -2 }
      }
    ]);
  });

  it(`holds at most ${LIMITS.MAX_INSERTS} effects on a bus`, () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    for (let i = 0; i < LIMITS.MAX_INSERTS; i++) {
      expect(run({ type: 'bus.addInsert', busId: 'a', insert: { type: 'eq' } }).ok).toBe(true);
    }
    expect(run({ type: 'bus.addInsert', busId: 'a', insert: { type: 'eq' } }).error).toMatch(
      /at most 8 effects/
    );
  });

  it("sets a bus's sends, before or after its fader, and removes them; each undone", () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    run({ type: 'bus.add', bus: { id: 'verb', name: 'Verb', kind: 'return' } });
    undoes([
      { type: 'bus.setSend', busId: 'a', to: 'verb', gain: -12, pre: true },
      { type: 'bus.setSend', busId: 'a', to: 'verb', gain: -6 },
      { type: 'bus.setSend', busId: 'a', to: 'verb', gain: null }
    ]);

    expect(bus('a').sends).toEqual([]);
    expect(run({ type: 'bus.setSend', busId: 'a', to: 'verb', gain: null }).error).toMatch(
      /sends nothing/
    );
    expect(run({ type: 'bus.setSend', busId: 'a', to: 'nope', gain: -6 }).error).toMatch(/No bus/);
    expect(run({ type: 'bus.setSend', busId: 'a', to: 'verb', gain: -90 }).error).toMatch(
      /-80 to 12 dB/
    );
  });

  it(`holds at most ${LIMITS.MAX_SENDS} sends from a bus or a clip`, () => {
    for (let i = 0; i <= LIMITS.MAX_SENDS; i++) {
      run({ type: 'bus.add', bus: { id: `r${i}`, name: `R${i}`, kind: 'return' } });
    }
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    addClip('c');
    for (let i = 0; i < LIMITS.MAX_SENDS; i++) {
      expect(run({ type: 'bus.setSend', busId: 'a', to: `r${i}`, gain: -6 }).ok).toBe(true);
      expect(run({ type: 'clip.setSend', clipId: 'c', to: `r${i}`, gain: -6 }).ok).toBe(true);
    }
    const last = `r${LIMITS.MAX_SENDS}`;
    expect(run({ type: 'bus.setSend', busId: 'a', to: last, gain: -6 }).error).toMatch(
      /at most 8 sends/
    );
    expect(run({ type: 'clip.setSend', clipId: 'c', to: last, gain: -6 }).error).toMatch(
      /at most 8 sends/
    );
  });

  it("sets a clip's output and sends; each undone; refuses a bus that is not there", () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    run({ type: 'bus.add', bus: { id: 'verb', name: 'Verb', kind: 'return' } });
    addClip('c');
    undoes([
      { type: 'clip.setOutput', clipId: 'c', output: 'a' },
      { type: 'clip.setSend', clipId: 'c', to: 'verb', gain: -12 },
      { type: 'clip.setSend', clipId: 'c', to: 'verb', gain: -3 },
      { type: 'clip.setSend', clipId: 'c', to: 'verb', gain: null }
    ]);

    expect(project().clips.c).toMatchObject({ output: 'a', sends: [] });
    expect(run({ type: 'clip.setOutput', clipId: 'c', output: 'nope' }).error).toMatch(/No bus/);
    expect(run({ type: 'clip.setSend', clipId: 'c', to: 'nope', gain: -6 }).error).toMatch(
      /No bus/
    );
    expect(addClip('d', { output: 'nope' }).error).toMatch(/No bus with id "nope"/);
    expect(addClip('e', { sends: [{ to: 'verb', gain: -6, pre: true }] }).error).toMatch(
      /a send is \{ to, gain \}/
    );
  });

  it('keeps a piece of a clip on its bus with its sends: split, cut and duplicate', () => {
    run({ type: 'bus.add', bus: { id: 'a', name: 'A', kind: 'bus' } });
    run({ type: 'bus.add', bus: { id: 'verb', name: 'Verb', kind: 'return' } });
    addClip('c', { output: 'a', sends: [{ to: 'verb', gain: -6 }] });
    run({ type: 'clip.split', clipId: 'c', time: 2, ids: ['c1', 'c2'] });
    run({ type: 'clip.cut', clipId: 'c2', from: 2.5, to: 3, ids: ['c3', 'c4'] });
    run({ type: 'clip.duplicate', clipId: 'c1', id: 'c5' });

    for (const id of ['c1', 'c3', 'c4', 'c5']) {
      expect(project().clips[id]).toMatchObject({ output: 'a', sends: [{ to: 'verb', gain: -6 }] });
    }
  });

  describe("a song's stems", () => {
    const stems = [
      { audioId: 'vocals.wav', label: 'Vocals' },
      { audioId: 'drums.wav', label: 'Drums' }
    ];

    it('get a bus each, named after the stem, going where the clip went; undone in one step', () => {
      run({ type: 'bus.add', bus: { id: 'group', name: 'Group', kind: 'bus' } });
      addClip('song', { output: 'group' });
      const before = project();

      run({
        type: 'clip.toStems',
        clipId: 'song',
        stems,
        ids: ['v', 'd'],
        rowIds: ['r2'],
        busIds: ['bv', 'bd']
      });

      expect(ids()).toEqual(['group', 'bv', 'bd', MASTER]);
      expect(bus('bv')).toEqual(createBus({ id: 'bv', name: 'Vocals', output: 'group' }));
      expect(project().clips.v.output).toBe('bv');
      expect(project().clips.d.output).toBe('bd');
      store.undo();
      expect(project()).toEqual(before);
    });

    it("share one separation's buses between the song's clips", () => {
      addClip('one');
      addClip('two', { start: 10 });
      store.transaction('Separate stems', () => {
        for (const clipId of ['one', 'two']) {
          run({ type: 'clip.toStems', clipId, stems, busIds: ['bv', 'bd'] });
        }
      });

      expect(ids()).toEqual(['bv', 'bd', MASTER]);
      const outputs = Object.values(project().clips).map(clip => [clip.audioId, clip.output]);
      expect(outputs.sort()).toEqual([
        ['drums.wav', 'bd'],
        ['drums.wav', 'bd'],
        ['vocals.wav', 'bv'],
        ['vocals.wav', 'bv']
      ]);
    });

    it('show what they carry when told: a bus made for a stem takes its icon', () => {
      addClip('song');
      run({
        type: 'clip.toStems',
        clipId: 'song',
        stems: [{ ...stems[0], icon: 'voice' }, stems[1]],
        busIds: ['bv', 'bd']
      });

      expect(bus('bv').icon).toBe('voice');
      expect(bus('bd')).not.toHaveProperty('icon');
    });
  });
});
