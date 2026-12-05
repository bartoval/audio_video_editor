/**
 * Buses through the engine (ADR 028): played live as the export renders them (buses, sends, a
 * bus's effects, Master's limiter and its latency), every bus's levels, a bus tapped, an export
 * with the limiter on as long as and the same bits as one with it off under its ceiling, and
 * changes while it plays without a click. What the checks measure goes to
 * .visual/measures/buses-<browser>.json.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { commands, server, userEvent } from 'vitest/browser';
import { createProject, createProjectStore } from '../../src/project';
import { MASTER } from '../../src/project/buses';
import { mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

const stereo = (seconds, sample) => {
  const buffer = new AudioBuffer({ length: seconds * RATE, numberOfChannels: 2, sampleRate: RATE });
  for (let channel = 0; channel < 2; channel++) {
    buffer.getChannelData(channel).forEach((_, i, data) => (data[i] = sample(i, channel)));
  }
  return buffer;
};
let seed = 5;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
const TONE = 0.3;
const LIBRARY = {
  'buses-tone.wav': stereo(4, i => TONE * Math.sin((2 * Math.PI * 440 * i) / RATE)),
  'buses-voice.wav': stereo(
    4,
    (i, channel) =>
      0.25 * Math.sin((2 * Math.PI * (180 + 60 * channel) * i) / RATE) + 0.05 * (2 * random() - 1)
  ),
  // For the clicks: no noise, so that a step stands out
  'buses-low.wav': stereo(4, i => 0.25 * Math.sin((2 * Math.PI * 220 * i) / RATE))
};
const engine = createEngine({ loader: new BufferLoader() });
const measures = {};
afterAll(() =>
  commands.writeFile(
    `.visual/measures/buses-${server.browser}.json`,
    JSON.stringify(measures, null, 2)
  )
);

/**
 * A project made by commands: the tone and the voice on clips, then `edits` run on it
 * @param {Array<Record<string, any>>} edits
 * @param {string} [voice] - the second clip's audio
 */
function projectOf(edits = [], voice = 'buses-voice.wav') {
  const store = createProjectStore({ ...createProject(), edgeFades: false, rows: [{ id: 'r' }] });
  const run = command => {
    const result = store.execute(command);
    if (!result.ok) throw new Error(result.error);
  };
  const clip = (id, audioId) => ({
    type: 'clip.add',
    clip: { id, rowId: 'r', audioId, start: 0, source: { start: 0, end: 4 } }
  });
  run(clip('tone', 'buses-tone.wav'));
  run(clip('voice', voice));
  edits.forEach(run);
  return store.getProject();
}

/** Master's limiter on, driven `gain` dB */
const limiter = (gain = 12) => ({
  type: 'bus.setInsert',
  busId: MASTER,
  insertId: 'master-limiter',
  values: { on: true, gain }
});

/** Two buses, a return, a compressor and an EQ on one, sends before and after a fader */
const ROUTED = [
  { type: 'bus.add', bus: { id: 'music', name: 'Music', kind: 'bus', gain: 0.8, pan: -0.2 } },
  { type: 'bus.add', bus: { id: 'vox', name: 'Vox', kind: 'bus' } },
  { type: 'bus.add', bus: { id: 'verb', name: 'Verb', kind: 'return', gain: 0.7 } },
  { type: 'clip.setOutput', clipId: 'tone', output: 'music' },
  { type: 'clip.setOutput', clipId: 'voice', output: 'vox' },
  { type: 'bus.addInsert', busId: 'vox', insert: { id: 'c', type: 'compressor' } },
  {
    type: 'bus.setInsert',
    busId: 'vox',
    insertId: 'c',
    values: { threshold: -30, ratio: 6, makeup: 3 }
  },
  { type: 'bus.addInsert', busId: 'music', insert: { id: 'e', type: 'eq' } },
  { type: 'bus.setSend', busId: 'vox', to: 'verb', gain: -6, pre: true },
  { type: 'bus.setSend', busId: 'music', to: 'verb', gain: -12 },
  { type: 'bus.addInsert', busId: 'verb', insert: { id: 'd', type: 'deesser' } }
];

const ready = () =>
  new Promise(resolve => {
    const check = status => {
      if (status.clips.tone?.state !== 'ready' || status.clips.voice?.state !== 'ready') return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = engine.status.subscribe(check);
    check(engine.status.get());
  });

/** What the master plays from 0 for `ms`, block by block at its timeline frame */
const played = async (ms, during = async () => {}) => {
  const capture = engine.tap(MASTER, 'capture');
  await capture.start();
  engine.play(0);
  await during();
  await wait(ms);
  const recording = await capture.stop();
  engine.pause(0);
  await wait(100);
  return recording.blocks.filter(block => block.timeline !== null);
};

/** Steps between two samples steeper than `slope` × 1.5: clicks */
const clicksIn = (blocks, slope) => {
  const clicks = [];
  let previous = null;
  for (const block of blocks) {
    block.channels[0].forEach((value, index) => {
      if (previous !== null && Math.abs(value - previous) > slope * 1.5) {
        clicks.push({ at: (block.timeline + index) / RATE, step: Math.abs(value - previous) });
      }
      previous = value;
    });
  }
  return clicks;
};

beforeAll(async () => {
  await userEvent.click(document.body);
  await storeLibrary('buses', LIBRARY);
});

afterEach(async () => {
  engine.setLoop(null);
  await wait(100);
});

describe('buses', () => {
  it('plays buses, sends, effects and the limiter as the export renders them, bit for bit', async () => {
    const project = projectOf([...ROUTED, limiter()]);
    engine.setMix(mix(project));
    await ready();
    const render = await engine.renderOffline(mix(project), { end: 2 });
    const blocks = await played(900);

    let bits = 0;
    for (const block of blocks.slice(0, -4)) {
      expect(block.channels[0]).toEqual(
        render.getChannelData(0).subarray(block.timeline, block.timeline + 128)
      );
      bits++;
    }
    expect(bits).toBeGreaterThan(200);
    expect(engine.status.get().latency).toBe(256);
    let most = 0;
    render.getChannelData(0).forEach(x => (most = Math.max(most, Math.abs(x))));
    measures.renderPeakDb = 20 * Math.log10(most);
    expect(most).toBeLessThanOrEqual(10 ** (-1 / 20));
  });

  it("gives every bus's levels since the last read, and taps a bus as a clip", async () => {
    const project = projectOf([...ROUTED, limiter()]);
    engine.setMix(mix(project));
    await ready();
    const loudness = engine.tap('vox', 'loudness');
    const reduction = engine.tap('vox', 'reduction');
    loudness.read();
    reduction.read();
    engine.levels();

    await played(700);
    const levels = engine.levels();
    // Read: cleared, and nothing plays now
    const again = engine.levels();
    const vox = loudness.read();
    const reduced = reduction.read();
    // Master tapped instead: its limiter's reduction
    const limited = engine.tap(MASTER, 'reduction');
    limited.read();
    await played(500);
    const master = limited.read();
    measures.levels = levels;
    measures.vox = { momentary: vox?.momentary, reduced, master };

    expect(Object.keys(levels).sort()).toEqual([MASTER, 'music', 'verb', 'vox']);
    for (const id of [MASTER, 'music', 'verb', 'vox'])
      expect(levels[id].peakLeft).toBeGreaterThan(0.01);
    expect(levels.music.rms).toBeGreaterThan(0);
    expect(again.vox.peakLeft).toBe(0);
    expect(vox.momentary).toBeGreaterThan(-40);
    expect(reduced.compressor).toBeLessThan(-1);
    expect(master.limiter).toBeLessThan(-1);
  });

  it('plays the same after the mixer is rebuilt with more memory: buses, effects, the limiter, lanes', async () => {
    const project = projectOf([
      ...ROUTED,
      limiter(),
      // A lane (ADR 027): the tone 6 dB down for a while
      {
        type: 'clip.setInRange',
        clipId: 'tone',
        range: { start: 0.2, end: 0.5 },
        offsets: { gain: -6 }
      }
    ]);
    engine.setMix(mix(project));
    await ready();
    const render = await engine.renderOffline(mix(project), { end: 2 });
    /** Blocks played the same as the render, bit for bit */
    const same = blocks => {
      for (const block of blocks.slice(0, -4)) {
        expect(block.channels[0]).toEqual(
          render.getChannelData(0).subarray(block.timeline, block.timeline + 128)
        );
      }
      return blocks.length - 4;
    };

    expect(same(await played(700))).toBeGreaterThan(150);
    await engine.outgrow();
    expect(same(await played(700))).toBeGreaterThan(150);
    expect(engine.status.get().latency).toBe(256);
    expect(Object.keys(engine.levels()).sort()).toEqual([MASTER, 'music', 'verb', 'vox']);
  });

  it('exports with the limiter on, under its ceiling, the same bits and length as with it off', async () => {
    const quiet = [{ type: 'clip.setGain', clipId: 'tone', gain: 0.5 }];
    const off = await engine.renderOffline(mix(projectOf(quiet)), { start: 0.5, end: 2.5 });
    const on = await engine.renderOffline(mix(projectOf([...quiet, limiter(0)])), {
      start: 0.5,
      end: 2.5
    });

    expect(on.length).toBe(off.length);
    expect(on.getChannelData(0)).toEqual(off.getChannelData(0));
    expect(on.getChannelData(1)).toEqual(off.getChannelData(1));

    // Its meter skips the limiter's delay: the same range measured
    const [measuredOff, measuredOn] = await Promise.all(
      [quiet, [...quiet, limiter(0)]].map(edits =>
        engine.measure(mix(projectOf(edits)), { start: 0.5, end: 2.5 })
      )
    );
    expect(measuredOn).toEqual(measuredOff);
  });

  it('changes buses while it plays without a click: a fader, a mute, a solo, a send, the limiter', async () => {
    const steps = [
      [{ type: 'bus.setGain', busId: 'music', gain: 0.1 }],
      [{ type: 'bus.setMuted', busId: 'vox', muted: true }],
      [{ type: 'bus.setSend', busId: 'music', to: 'verb', gain: 6 }],
      [limiter(0)],
      [{ type: 'clip.setOutput', clipId: 'tone', output: 'vox' }]
    ];
    let edits = [...ROUTED];
    const project = () => projectOf(edits, 'buses-low.wav');
    engine.setMix(mix(project()));
    await ready();

    const blocks = await played(250, async () => {
      for (const step of steps) {
        await wait(150);
        edits = [...edits, ...step];
        engine.setMix(mix(project()));
      }
      await wait(150);
      engine.setMix(mix(project(), { solo: ['music'] }));
      await wait(150);
      engine.setMix(mix(project()));
    });

    // The steepest the two tones step by themselves, twice over for the buses' gains
    const slope =
      2 *
      (TONE * 2 * Math.sin((Math.PI * 440) / RATE) + 0.25 * 2 * Math.sin((Math.PI * 220) / RATE));
    measures.clickSlope = slope;
    expect(blocks.length).toBeGreaterThan(400);
    expect(clicksIn(blocks, slope)).toEqual([]);
  });
});
