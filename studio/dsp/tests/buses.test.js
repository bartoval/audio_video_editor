/**
 * Buses in the module (ADR 028) against the plain reference (tests/integration/referenceBuses.js),
 * in double: routing through buses, nested and by sends, before and after the fader, mute and
 * solo, a bus's own effects; identity where nothing is routed; Master's limiter; and no click
 * when anything changes while it plays. What it measures goes to dsp/build/buses.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  BLOCK,
  MAX_BUSES,
  MixerLink,
  OfflineMixer,
  RECORD,
  busChainRecord,
  busMixRecord,
  busPlaceRecord,
  busRemoveRecord,
  busSendRecord,
  chainData,
  copySource,
  record,
  sourceRecord,
  voiceRecords,
  voiceRouteRecord,
  voiceSendRecord
} from '../../src/lib/audio/mixer/module.js';
import { referenceBusMix } from '../../tests/integration/referenceBuses.js';
import { createClip, createProject } from '../../src/project/model.js';
import { MASTER, createBus, createInsert, createMaster } from '../../src/project/buses.js';
import { eqOf, insertOf, mix } from '../../src/project/mix.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(
  readFileSync(path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm'))
);
const RATE = 48000;
const SECONDS = 1;

const measured = {};
afterAll(() => {
  const build = path.join(here, '..', 'build');
  mkdirSync(build, { recursive: true });
  writeFileSync(path.join(build, 'buses.json'), JSON.stringify(measured, null, 2));
});

/** An AudioBuffer as the reference reads one: partials and noise, different per seed */
const audio = (seed, channels = 2) => {
  let noise = 99 + seed * 31;
  const length = 2 * RATE;
  const data = Array.from({ length: channels }, () => new Float32Array(length));
  for (let i = 0; i < length; i++) {
    noise = (noise * 1664525 + 1013904223) >>> 0;
    const t = i / RATE;
    data[0][i] =
      0.3 * Math.sin(2 * Math.PI * (150 + 70 * seed) * t) + 0.05 * (noise / 2 ** 32 - 0.5);
    if (channels === 2) data[1][i] = 0.25 * Math.sin(2 * Math.PI * (900 + 110 * seed) * t);
  }
  return {
    sampleRate: RATE,
    length,
    numberOfChannels: channels,
    getChannelData: channel => data[channel]
  };
};
const LIBRARY = { a: audio(0), b: audio(1), c: audio(2, 1) };

/** A project of these clips (each `{ id, audioId, ...fields }`) and buses, Master last */
const projectOf = (clips, buses = []) => ({
  ...createProject(),
  edgeFades: false,
  rows: [{ id: 'r' }],
  buses: [...buses, ...(buses.some(bus => bus.id === MASTER) ? [] : [createMaster()])],
  clips: Object.fromEntries(
    clips.map(({ id, ...fields }) => [
      id,
      createClip({ id, rowId: 'r', start: 0, source: { start: 0, end: SECONDS }, ...fields })
    ])
  )
});
const bus = (id, fields = {}) => createBus({ id, name: id, ...fields });

/**
 * A project played by the module from 0, as the engine plans it: each bus on a slot (Master 0,
 * the others in the processing order), each clip a voice in id order. Its output in double.
 * `changes(block)` may return records to apply before a block: given the slots.
 */
function play(project, { solo = [], seconds = SECONDS, changes = () => [] } = {}) {
  const mixer = new OfflineMixer(module, { sampleRate: RATE, maxBytes: 128 << 20 });
  const played = mix(project, { solo });
  const order = played.busOrder.filter(id => id !== MASTER);
  const slots = new Map([[MASTER, 0], ...order.map((id, i) => [id, i + 1])]);
  const slotOf = id => slots.get(id) ?? 0;
  const records = [record(RECORD.EDGE, -1, [0])];
  for (const [id, entry] of Object.entries(played.buses)) {
    const slot = slotOf(id);
    const output = entry.output === null ? null : slotOf(entry.output);
    records.push(
      busPlaceRecord(slot, {
        output,
        rank: id === MASTER ? MAX_BUSES : order.indexOf(id),
        heard: entry.heard
      }),
      busMixRecord(slot, entry),
      ...entry.sends.map((send, k) =>
        busSendRecord(slot, k, { to: slotOf(send.to), gain: send.gain, pre: send.pre })
      )
    );
    const data = chainData(entry.inserts, insertId =>
      entry.inserts.findIndex(each => each.id === insertId)
    );
    const address = mixer.heap.alloc(data.byteLength);
    new Float64Array(mixer.memory.buffer, address, data.length).set(data);
    records.push(busChainRecord(slot, { address, doubles: data.length }));
  }
  const sources = new Map();
  Object.keys(project.clips)
    .sort()
    .forEach((id, voice) => {
      const clip = played.clips[id];
      const file = LIBRARY[project.clips[id].audioId];
      let source = sources.get(file);
      if (!source) {
        source = copySource(mixer.heap, mixer.memory, file);
        sources.set(file, source);
      }
      records.push(
        ...voiceRecords(voice, {
          start: clip.start,
          offset: Math.round(clip.offset * RATE),
          length: Math.round(clip.duration * RATE),
          duration: clip.duration,
          muted: clip.muted,
          order: voice,
          gain: clip.gain,
          pan: clip.pan,
          fades: clip.fades,
          eq: eqOf(clip),
          solo: null,
          gate: insertOf(clip, 'gate'),
          compressor: insertOf(clip, 'compressor'),
          deesser: insertOf(clip, 'deesser')
        }),
        sourceRecord(voice, source, file.numberOfChannels, file.length, true),
        voiceRouteRecord(voice, slotOf(clip.output)),
        ...clip.sends.map((send, k) =>
          voiceSendRecord(voice, k, { to: slotOf(send.to), gain: send.gain })
        )
      );
    });
  mixer.apply([...records, record(RECORD.PLAY, -1, [0], 0)]);
  const frames = Math.round(seconds * RATE);
  const out = [new Float64Array(frames), new Float64Array(frames)];
  const float = [new Float32Array(frames), new Float32Array(frames)];
  const { exports, memory } = mixer.instance;
  for (let at = 0, block = 0; at < frames; at += BLOCK, block++) {
    const due = changes(block, { slotOf, mixer });
    if (due.length) mixer.apply(due);
    const [l, r] = mixer.instance.process(at);
    const count = Math.min(BLOCK, frames - at);
    for (const channel of [0, 1]) {
      const doubles = new Float64Array(memory.buffer, exports.fx_last_block(channel) >>> 0, BLOCK);
      out[channel].set(doubles.subarray(0, count), at);
    }
    float[0].set(l.subarray(0, count), at);
    float[1].set(r.subarray(0, count), at);
  }
  return { left: out[0], right: out[1], float, mixer, slotOf };
}

/** The largest difference between the module and the reference */
function against(project, options = {}) {
  const module = play(project, options);
  const [left, right] = referenceBusMix(project, LIBRARY, {
    to: options.seconds ?? SECONDS,
    sampleRate: RATE,
    solo: options.solo
  });
  let worst = 0;
  for (let i = 0; i < left.length; i++) {
    worst = Math.max(
      worst,
      Math.abs(module.left[i] - left[i]),
      Math.abs(module.right[i] - right[i])
    );
  }
  return { worst, module, reference: [left, right] };
}

const CLIPS = [
  { id: 'k1', audioId: 'a', gain: 0.8, pan: -0.3 },
  { id: 'k2', audioId: 'b', gain: 0.6, pan: 0.5 },
  { id: 'k3', audioId: 'c', gain: 0.9, pan: 0.2 }
];

describe('buses against the plain reference, within 1e-9', () => {
  it('plays a clip through a bus that does nothing as it played straight to Master, bit for bit', () => {
    const straight = play(projectOf(CLIPS));
    const through = play(
      projectOf(
        CLIPS.map(clip => ({ ...clip, output: 'x' })),
        [bus('x')]
      )
    );

    expect(through.float).toEqual(straight.float);
    expect(through.left).toEqual(straight.left);
  });

  it('plays a project with buses nothing goes to as it played without them, bit for bit', () => {
    const plain = play(projectOf(CLIPS));
    const unused = play(
      projectOf(CLIPS, [
        bus('x', { gain: 0.2, inserts: [createInsert('compressor', 'c')] }),
        bus('y', { kind: 'return' })
      ])
    );

    expect(unused.left).toEqual(plain.left);
    expect(unused.right).toEqual(plain.right);
  });

  const CASES = {
    'a clip to a bus, its fader and balance moved': projectOf(
      [{ ...CLIPS[0], output: 'x' }, CLIPS[1]],
      [bus('x', { gain: 0.5, pan: -0.4 })]
    ),
    'buses nested: clips to a group to Master': projectOf(
      [
        { ...CLIPS[0], output: 'kick' },
        { ...CLIPS[1], output: 'snare' },
        { ...CLIPS[2], output: 'group' }
      ],
      [
        bus('kick', { output: 'drums', gain: 1.3 }),
        bus('snare', { output: 'drums', pan: 0.6 }),
        bus('drums', { output: 'group', gain: 0.7 }),
        bus('group', { pan: -0.2, gain: 1.1 })
      ]
    ),
    'a send to a return, the fader moved': projectOf(
      [
        { ...CLIPS[0], output: 'x' },
        { ...CLIPS[1], sends: [{ to: 'verb', gain: -9 }] }
      ],
      [
        bus('x', { gain: 0.5, sends: [{ to: 'verb', gain: -6, pre: false }] }),
        bus('verb', { kind: 'return', gain: 0.8, pan: 0.3 })
      ]
    ),
    'pre and post sends, the fader down and the bus muted': projectOf(
      [{ ...CLIPS[0], output: 'x' }, CLIPS[1]],
      [
        bus('x', {
          gain: 0.25,
          muted: true,
          sends: [
            { to: 'pre', gain: -3, pre: true },
            { to: 'post', gain: 0, pre: false }
          ]
        }),
        bus('pre', { kind: 'return' }),
        bus('post', { kind: 'return' })
      ]
    ),
    "a bus's EQ and compressor on what is summed into it": projectOf(
      [
        { ...CLIPS[0], output: 'x' },
        { ...CLIPS[1], output: 'x' }
      ],
      [
        bus('x', {
          inserts: [
            {
              id: 'e',
              type: 'eq',
              on: true,
              bands: [
                { type: 'peaking', frequency: 300, gain: 6, q: 1, on: true },
                { type: 'peaking', frequency: 2500, gain: -9, q: 2, on: true }
              ]
            },
            { ...createInsert('compressor', 'c'), threshold: -24, ratio: 6, knee: 3, makeup: 4 }
          ]
        })
      ]
    )
  };

  it.each(Object.keys(CASES))('plays %s', name => {
    const { worst, module } = against(CASES[name]);
    measured[name] = worst;
    expect(worst).toBeLessThan(1e-9);
    // It plays something
    expect(module.left.some(x => Math.abs(x) > 0.01)).toBe(true);
  });

  it("keeps a muted bus's pre-fader sends playing, and its post-fader ones silent", () => {
    /** A clip to a muted bus that sends before and after its fader, one return muted */
    const through = mutedReturn =>
      play(
        projectOf(
          [{ ...CLIPS[0], output: 'x' }],
          [
            bus('x', {
              muted: true,
              sends: [
                { to: 'pre', gain: 0, pre: true },
                { to: 'post', gain: 0, pre: false }
              ]
            }),
            bus('pre', { kind: 'return', muted: mutedReturn === 'pre' }),
            bus('post', { kind: 'return', muted: mutedReturn === 'post' })
          ]
        )
      );

    expect(through('post').left.some(x => Math.abs(x) > 0.01)).toBe(true);
    expect(through('pre').left.every(x => x === 0)).toBe(true);
  });

  describe('solo', () => {
    // b1 goes to b and sends to the return before b's fader; a1 goes to a
    const project = projectOf(
      [{ ...CLIPS[0], output: 'a' }, { ...CLIPS[1], output: 'b' }, { ...CLIPS[2] }],
      [
        bus('a'),
        bus('b', { sends: [{ to: 'verb', gain: 0, pre: true }] }),
        bus('verb', { kind: 'return' })
      ]
    );

    it.each([[['a']], [['b']], [['verb']], [['a', 'b']]])(
      'plays the solo of %j as the reference does',
      solo => {
        const { worst } = against(project, { solo });
        measured[`solo ${solo.join(', ')}`] = worst;
        expect(worst).toBeLessThan(1e-9);
      }
    );

    it("lets nothing of a bus a solo leaves out through a return: a's solo is a alone", () => {
      const soloed = play(project, { solo: ['a'] });
      const only = play(
        projectOf(
          [{ ...CLIPS[0], output: 'a' }],
          [bus('a'), bus('b'), bus('verb', { kind: 'return' })]
        )
      );

      expect(soloed.left).toEqual(only.left);
      expect(soloed.right).toEqual(only.right);
    });
  });
});

describe("Master's limiter", () => {
  const loud = projectOf(
    CLIPS.map(clip => ({ ...clip, gain: 3.9 })),
    [
      {
        ...createMaster(),
        inserts: createMaster().inserts.map(insert =>
          insert.type === 'limiter' ? { ...insert, on: true, gain: 6 } : insert
        )
      }
    ]
  );

  it('keeps every sample under its ceiling, its output its input 256 frames late', () => {
    const { float, mixer } = play(loud);
    const status = new MixerLink(mixer.memory, mixer.instance.layout).status();
    let most = 0;
    for (const channel of float) for (const x of channel) most = Math.max(most, Math.abs(x));

    expect(status.latency).toBe(256);
    expect(float[0].subarray(0, 256).every(x => x === 0)).toBe(true);
    expect(most).toBeLessThanOrEqual(10 ** (-1 / 20));
    measured['limited Master, highest sample (dBFS)'] = 20 * Math.log10(most);
  });

  it('is bit-transparent, only late, while what comes in stays under its ceiling', () => {
    const quiet = projectOf(CLIPS.map(clip => ({ ...clip, gain: 0.3 })));
    const limited = projectOf(
      CLIPS.map(clip => ({ ...clip, gain: 0.3 })),
      [
        {
          ...createMaster(),
          inserts: createMaster().inserts.map(insert =>
            insert.type === 'limiter' ? { ...insert, on: true } : insert
          )
        }
      ]
    );
    const direct = play(quiet).float;
    const late = play(limited).float;

    expect(late[0].subarray(256)).toEqual(direct[0].subarray(0, direct[0].length - 256));
    expect(late[1].subarray(256)).toEqual(direct[1].subarray(0, direct[1].length - 256));
  });
});

describe('a change while it plays', () => {
  // A steady tone to a bus with a return, Master's limiter at hand
  const tone = {
    sampleRate: RATE,
    length: 2 * RATE,
    numberOfChannels: 1,
    getChannelData: () =>
      Float32Array.from(
        { length: 2 * RATE },
        (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / RATE)
      )
  };
  LIBRARY.tone = tone;
  const base = () =>
    projectOf(
      [{ id: 't', audioId: 'tone', output: 'x', sends: [{ to: 'verb', gain: -60 }] }],
      [
        bus('x', {
          gain: 0.7,
          inserts: [
            {
              ...createInsert('eq', 'e'),
              on: false,
              bands: [{ type: 'peaking', frequency: 440, gain: 12, q: 1, on: true }]
            }
          ]
        }),
        bus('y', { gain: 0.2 }),
        bus('verb', { kind: 'return' })
      ]
    );
  /** The steepest step between two output samples, past the start; and the loudest level */
  const steepest = ({ float }) => {
    let most = 0;
    let level = 0;
    for (let i = 2000; i < float[0].length; i++) {
      most = Math.max(most, Math.abs(float[0][i] - float[0][i - 1]));
      level = Math.max(level, Math.abs(float[0][i]));
    }
    return { most, level };
  };
  /** The tone's own steepest step at a level */
  const own = level => level * 2 * Math.sin((Math.PI * 440) / RATE);
  const at = 100;

  const CHANGES = {
    "a bus's fader, down to -20 dB": ({ slotOf }) => [
      busMixRecord(slotOf('x'), { gain: 0.1, pan: 0, muted: false })
    ],
    "a bus's balance, all the way left": ({ slotOf }) => [
      busMixRecord(slotOf('x'), { gain: 1, pan: -1, muted: false })
    ],
    'a bus muted': ({ slotOf }) => [busMixRecord(slotOf('x'), { gain: 1, pan: 0, muted: true })],
    'a send up from -60 to 0 dB': ({ slotOf }) => [
      voiceSendRecord(0, 0, { to: slotOf('verb'), gain: 0 })
    ],
    "a bus's EQ switched on (+12 dB)": ({ slotOf, mixer }) => {
      const data = chainData(
        [
          {
            id: 'e',
            type: 'eq',
            params: {
              on: true,
              bands: [{ type: 'peaking', frequency: 440, gain: 12, q: 1, on: true }]
            }
          }
        ],
        () => 0
      );
      const address = mixer.heap.alloc(data.byteLength);
      new Float64Array(mixer.memory.buffer, address, data.length).set(data);
      return [busChainRecord(slotOf('x'), { address, doubles: data.length })];
    },
    "a bus's output moved to a quieter bus": ({ slotOf }) => [
      busPlaceRecord(slotOf('x'), { output: slotOf('y'), rank: 0, heard: true })
    ],
    "a clip's output moved to another bus": ({ slotOf }) => [voiceRouteRecord(0, slotOf('y'))],
    'a bus removed, its clip sent to Master': ({ slotOf }) => [
      voiceRouteRecord(0, 0),
      busRemoveRecord(slotOf('x'))
    ],
    "Master's limiter switched on": ({ mixer }) => {
      const inserts = createMaster().inserts.map(({ id, type, ...params }) => ({
        id,
        type,
        params: type === 'limiter' ? { ...params, on: true } : params
      }));
      const data = chainData(inserts, id => inserts.findIndex(each => each.id === id));
      const address = mixer.heap.alloc(data.byteLength);
      new Float64Array(mixer.memory.buffer, address, data.length).set(data);
      return [busChainRecord(0, { address, doubles: data.length })];
    }
  };

  describe("a bus's effects in another order, and a send moved across its fader", () => {
    // An EQ (+12 dB at the tone) then a compressor, on a bus at half, sending after its fader
    const ordered = () =>
      projectOf(
        [{ id: 't', audioId: 'tone', output: 'x' }],
        [
          bus('x', {
            gain: 0.5,
            inserts: [
              {
                ...createInsert('eq', 'e'),
                bands: [{ type: 'peaking', frequency: 440, gain: 12, q: 1, on: true }]
              },
              {
                ...createInsert('compressor', 'c'),
                threshold: -30,
                ratio: 8,
                attack: 1,
                release: 50
              }
            ],
            sends: [{ to: 'verb', gain: -3, pre: false }]
          }),
          bus('verb', { kind: 'return' })
        ]
      );
    const MOVES = {
      'the compressor moved before the EQ': ({ slotOf, mixer }) => {
        const { inserts } = mix(ordered()).buses.x;
        const swapped = [inserts[1], inserts[0]];
        const data = chainData(swapped, id => (id === 'e' ? 0 : 1));
        const address = mixer.heap.alloc(data.byteLength);
        new Float64Array(mixer.memory.buffer, address, data.length).set(data);
        return [busChainRecord(slotOf('x'), { address, doubles: data.length })];
      },
      'the send moved before the fader': ({ slotOf }) => [
        busSendRecord(slotOf('x'), 0, { to: slotOf('verb'), gain: -3, pre: true })
      ]
    };

    it.each(Object.keys(MOVES))('plays %s without a click: out, across, back in', name => {
      const played = play(ordered(), {
        changes: (block, context) => (block === at ? MOVES[name](context) : [])
      });
      const { most, level } = steepest(played);
      measured[`steepest step against the tone's own, ${name}`] = most / own(level);
      expect(most).toBeLessThanOrEqual(own(level) * 1.05);
      const unchanged = play(ordered()).float;
      expect([...played.float[0].subarray(-1000), ...played.float[1].subarray(-1000)]).not.toEqual([
        ...unchanged[0].subarray(-1000),
        ...unchanged[1].subarray(-1000)
      ]);
    });
  });

  it.each(Object.keys(CHANGES))('changes %s without a click', name => {
    const played = play(base(), {
      changes: (block, context) => (block === at ? CHANGES[name](context) : [])
    });
    const { most, level } = steepest(played);
    measured[`steepest step against the tone's own, ${name}`] = most / own(level);
    // Never steeper than the tone itself at the loudest it played: a ramp, not a jump
    expect(most).toBeLessThanOrEqual(own(level) * 1.05);
    // And it changed what plays
    const unchanged = play(base()).float;
    expect([...played.float[0].subarray(-1000), ...played.float[1].subarray(-1000)]).not.toEqual([
      ...unchanged[0].subarray(-1000),
      ...unchanged[1].subarray(-1000)
    ]);
  });
});
