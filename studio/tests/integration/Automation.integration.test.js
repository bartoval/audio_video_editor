/**
 * A clip's automation through the engine (ADR 027): its lanes written into the mixer's memory,
 * played as the export renders them, measured as they play, compared Before/After with a draft
 * that changes a range, and swapped under the playhead without a click. What the checks measure
 * goes to .visual/measures/automation-<browser>.json.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { commands, server, userEvent } from 'vitest/browser';
import { createProject, createProjectStore } from '../../src/project';
import { createDeesser, createGate } from '../../src/project/dynamics';
import { clipMix, mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const LEVEL = 0.5;
const HZ = 1000;
/** A range's ramps (20 ms) and a cell of the grid the mixer reads lanes on (16 frames) */
const EDGE = 0.02 + 16 / RATE;

// A tone with some noise on top: something for the gate and the de-esser to do
const tone = new AudioBuffer({ length: 4 * RATE, numberOfChannels: 2, sampleRate: RATE });
let seed = 3;
const random = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 2 ** 32;
for (let channel = 0; channel < 2; channel++) {
  tone.getChannelData(channel).forEach((_, i, data) => {
    data[i] = LEVEL * Math.sin((2 * Math.PI * HZ * i) / RATE) + 0.02 * (2 * random() - 1);
  });
}
const engine = createEngine({ loader: new BufferLoader() });
const measures = {};
afterAll(() =>
  commands.writeFile(
    `.visual/measures/automation-${server.browser}.json`,
    JSON.stringify(measures, null, 2)
  )
);

/** A project with the tone as clip c0, these slots on it, then these commands run on it */
function projectOf(fields = {}, edits = []) {
  const store = createProjectStore({ ...createProject(), edgeFades: false, rows: [{ id: 'r' }] });
  const run = command => {
    const result = store.execute(command);
    if (!result.ok) throw new Error(result.error);
  };
  run({
    type: 'clip.add',
    clip: {
      id: 'c0',
      rowId: 'r',
      audioId: 'automation-tone.wav',
      start: 0,
      source: { start: 0, end: 4 },
      ...fields
    }
  });
  edits.forEach(edit => run({ clipId: 'c0', ...edit }));
  return store.getProject();
}
const range = (start, end, change) => ({
  type: 'clip.setInRange',
  range: { start, end },
  ...change
});

/** Lanes on gain, pan, a gate's switch and a de-esser's frequency */
const LANED = [
  { gate: { ...createGate(), on: false, threshold: -12 }, deesser: createDeesser() },
  [
    range(0.2, 0.45, { offsets: { gain: -6 } }),
    range(0.3, 0.6, { fields: { 'gate.on': true } }),
    {
      type: 'clip.setAutomation',
      param: 'pan',
      points: [
        [0, -0.6],
        [1, 0.6]
      ]
    },
    range(0.1, 0.8, { offsets: { 'deesser.frequency': 1 } })
  ]
];

const ready = () =>
  new Promise(resolve => {
    const check = status => {
      if (status.clips.c0?.state !== 'ready') return;
      unsubscribe();
      resolve();
    };
    const unsubscribe = engine.status.subscribe(check);
    check(engine.status.get());
  });

/** What the master plays from 0 for `ms`, block by block at its timeline frame */
const played = async (ms, during = async () => {}) => {
  const capture = engine.tap('master', 'capture');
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
/** The tone's own steepest step (its noise's included), at a gain */
const slopeAt = gain => gain * (LEVEL * 2 * Math.sin((Math.PI * HZ) / RATE) + 0.08);

beforeAll(async () => {
  await userEvent.click(document.body);
  await storeLibrary('automation', { 'automation-tone.wav': tone });
});

afterEach(async () => {
  engine.compare(null);
  engine.setPreview('c0', null);
  await wait(100);
});

describe('automation', () => {
  it('plays a clip with lanes as the export renders it, bit for bit', async () => {
    const project = projectOf(...LANED);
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
  });

  it('measures what its lanes play: a clip 6 dB down all through measures 6 LU less', async () => {
    const plain = projectOf();
    const lowered = projectOf({}, [range(0, 4, { offsets: { gain: -6 } })]);
    const [before, after] = await Promise.all(
      [plain, lowered].map(project => engine.measure(mix(project), { end: 3, target: 'c0' }))
    );

    measures.measured = { before: before.integrated, after: after.integrated };
    expect(after.integrated - before.integrated).toBeCloseTo(-6, 1);
  });

  it('compares a draft that changes a range: Before and After null outside it', async () => {
    engine.setMix(mix(projectOf()));
    await ready();
    const draft = projectOf({}, [range(0.3, 0.5, { offsets: { gain: -6 } })]).clips.c0;
    engine.setPreview('c0', clipMix(draft));
    engine.compare('c0', { match: false });
    await wait(300);

    engine.hear('before');
    const before = new Map((await played(800)).map(block => [block.timeline, block.channels[0]]));
    engine.hear('after');
    const after = await played(800);

    let outside = 0;
    let inside = 0;
    let worst = 0;
    for (const block of after) {
      const heard = before.get(block.timeline);
      if (!heard || block.timeline + 128 > 0.75 * RATE) continue;
      block.channels[0].forEach((value, i) => {
        const time = (block.timeline + i) / RATE;
        if (time < 0.3 - EDGE || time >= 0.5 + EDGE) {
          expect(value).toBe(heard[i]);
          outside++;
        } else if (time >= 0.3 && time < 0.5) {
          worst = Math.max(worst, Math.abs(value - heard[i] * 10 ** (-6 / 20)));
          inside++;
        }
      });
    }
    measures.rangeAgainstBefore = worst;
    expect(outside).toBeGreaterThan(0.3 * RATE);
    expect(inside).toBeGreaterThan(0.15 * RATE);
    expect(worst).toBeLessThan(1e-6);
  });

  it('swaps lanes under the playhead without a click, both ways', async () => {
    engine.setMix(mix(projectOf()));
    await ready();
    const draft = projectOf({}, [range(0.1, 3, { offsets: { gain: -12 } })]).clips.c0;

    const blocks = await played(250, async () => {
      await wait(350);
      engine.setPreview('c0', clipMix(draft));
      await wait(300);
      engine.setPreview('c0', null);
    });

    expect(blocks.length).toBeGreaterThan(300);
    expect(clicksIn(blocks, slopeAt(1))).toEqual([]);
  });
});
