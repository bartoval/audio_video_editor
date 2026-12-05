/**
 * Before/After (ADR 017 §3): a compared clip plays as two voices of the mixer in sync, the clip
 * as committed (Before) and with its draft (After, the clip's preview); one is heard, swapped by
 * a 20 ms equal-power crossfade; with Match loudness the louder one is turned down to the other's
 * integrated loudness, measured offline. What the checks measure goes to
 * .visual/measures/compare.json.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { commands, server, userEvent } from 'vitest/browser';
import { createClip } from '../../src/project';
import { PROJECT_VERSION } from '../../src/project/model';
import { createEq } from '../../src/project/eq';
import { createCompressor, createDeesser, createGate } from '../../src/project/dynamics';
import { clipMix, mix } from '../../src/project/mix';
import { createEngine, PROJECT_RATE } from '../../src/lib/audio/engine';
import BufferLoader from '../../src/services/local/BufferLoader';
import { storeLibrary } from './conformedLibrary';

const RATE = PROJECT_RATE;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const LEVEL = 0.5;
const HZ = 1000;

const tone = new AudioBuffer({ length: 4 * RATE, numberOfChannels: 2, sampleRate: RATE });
for (let channel = 0; channel < 2; channel++) {
  tone.getChannelData(channel).forEach((_, i, data) => {
    data[i] = LEVEL * Math.sin((2 * Math.PI * HZ * i) / RATE);
  });
}
// Steps: 2 s at -30 dBFS, then 2 s at -10, so each part of it has its own loudness
const steps = new AudioBuffer({ length: 4 * RATE, numberOfChannels: 2, sampleRate: RATE });
for (let channel = 0; channel < 2; channel++) {
  steps.getChannelData(channel).forEach((_, i, data) => {
    const level = i < 2 * RATE ? 10 ** (-30 / 20) : 10 ** (-10 / 20);
    data[i] = level * Math.sin((2 * Math.PI * HZ * i) / RATE);
  });
}
const engine = createEngine({ loader: new BufferLoader() });
/** What the checks measured, by browser */
const measures = {};
afterAll(() =>
  commands.writeFile(
    `.visual/measures/compare-${server.browser}.json`,
    JSON.stringify(measures, null, 2)
  )
);

const BASE = { audioId: 'compare-tone.wav', start: 0, source: { start: 0, end: 4 } };
/** The clip with these fields: in a project, or as a draft previews it */
const clipOf = fields => createClip({ id: 'c0', rowId: 'r', ...BASE, ...fields });
const projectOf = fields => ({
  version: PROJECT_VERSION,
  edgeFades: false,
  video: null,
  bpm: 120,
  rows: [{ id: 'r' }],
  clips: { c0: clipOf(fields) },
  markers: []
});
const draft = fields => clipMix(clipOf(fields));

const EQ = {
  ...createEq(),
  bands: [{ type: 'peaking', frequency: 1000, gain: 6, q: 1, on: true }]
};
const DYNAMICS = {
  gate: { ...createGate(), threshold: -60 },
  compressor: { ...createCompressor(), threshold: -24, ratio: 4 },
  deesser: { ...createDeesser(), frequency: 2000 }
};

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

/** The compare's loudness, once it is no longer pending */
const matched = async () => {
  for (let tries = 0; tries < 200; tries++) {
    const loudness = engine.status.get().compare?.loudness;
    if (loudness && loudness.state !== 'pending') return loudness;
    await wait(25);
  }
  throw new Error('Match loudness did not settle');
};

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

/** The left channel of what played, by timeline frame */
const byFrame = blocks => new Map(blocks.map(block => [block.timeline, block.channels[0]]));

/** Steps between two samples steeper than `slope` × 1.5: clicks, as the edge-click test counts */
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
/** The tone's own steepest step, at a gain */
const slopeAt = gain => LEVEL * gain * 2 * Math.sin((Math.PI * HZ) / RATE);

beforeAll(async () => {
  await userEvent.click(document.body);
  await storeLibrary('compare', { 'compare-tone.wav': tone, 'compare-steps.wav': steps });
});

afterEach(async () => {
  engine.compare(null);
  engine.setPreview('c0', null);
  engine.setLoop(null);
  await wait(100);
});

describe('Before/After', () => {
  it('plays both versions in sync: with the same draft, Before and After are the same bits', async () => {
    engine.setMix(mix(projectOf({ eq: EQ, ...DYNAMICS })));
    await ready();
    engine.setPreview('c0', draft({ eq: EQ, ...DYNAMICS }));
    engine.compare('c0', { match: false });
    await wait(300);

    engine.hear('before');
    const before = byFrame(await played(700));
    engine.hear('after');
    const after = byFrame(await played(700));

    let compared = 0;
    for (const [frame, samples] of before) {
      if (!after.has(frame) || frame + 128 > 0.6 * RATE) continue;
      expect(after.get(frame)).toEqual(samples);
      compared++;
    }
    expect(compared).toBeGreaterThan(150);
  });

  it('swaps the versions while playing, both ways, and ends the compare: no click', async () => {
    engine.setMix(mix(projectOf({})));
    await ready();
    engine.setPreview('c0', draft({ eq: EQ, ...DYNAMICS }));
    engine.compare('c0', { match: false });
    await wait(300);

    const blocks = await played(150, async () => {
      for (const side of ['before', 'after', 'before', 'after', 'before']) {
        await wait(150);
        engine.hear(side);
      }
      await wait(150);
      engine.compare(null);
    });

    // The draft's EQ raises the tone 6 dB: the steeper of the two versions' own steps
    expect(blocks.length).toBeGreaterThan(300);
    expect(clicksIn(blocks, slopeAt(2))).toEqual([]);
    expect(engine.status.get().compare).toBeNull();
  });

  it('keeps no click while After waits for the render of a new pitch', async () => {
    engine.setMix(mix(projectOf({})));
    await ready();
    engine.setPreview('c0', draft({ gain: 0.8 }));
    engine.compare('c0', { match: false });
    await wait(300);

    let rendered = 0;
    const blocks = await played(300, async () => {
      await wait(300);
      const asked = performance.now();
      engine.setPreview('c0', draft({ gain: 0.8, pitch: 2 }));
      // After is silent until its render is ready, then fades in
      for (let tries = 0; tries < 200 && !rendered; tries++) {
        await wait(25);
        if (
          engine.status.get().clips.c0?.state === 'ready' &&
          engine.status.get().clips.c0.version > 1
        )
          rendered = performance.now() - asked;
      }
    });
    measures.renderWaitMs = Math.round(rendered);

    expect(rendered).toBeGreaterThan(0);
    // A tone 2 semitones up is steeper
    expect(clicksIn(blocks, slopeAt(0.8) * 2 ** (2 / 12))).toEqual([]);
  });
});

describe('Match loudness', () => {
  it('turns After down 6 dB when the draft adds 6 dB, and then it nulls Before', async () => {
    engine.setMix(mix(projectOf({})));
    await ready();
    engine.setPreview('c0', draft({ gain: 10 ** (6 / 20) }));
    engine.compare('c0');
    const loudness = await matched();

    expect(loudness.state).toBe('ready');
    expect(loudness.down).toBe('after');
    expect(Math.abs(loudness.db + 6)).toBeLessThanOrEqual(0.05);

    engine.hear('after');
    const after = byFrame(await played(600));
    engine.hear('before');
    const before = byFrame(await played(600));
    let worst = 0;
    for (const [frame, samples] of before) {
      const other = after.get(frame);
      if (!other || frame + 128 > 0.5 * RATE) continue;
      samples.forEach((value, i) => (worst = Math.max(worst, Math.abs(value - other[i]))));
    }
    measures.matchedNull = worst;
    measures.match6dB = loudness.db;
    expect(worst).toBeLessThan(1e-6);
  });

  it('never turns the quieter version up: a draft 6 dB down turns Before down', async () => {
    engine.setMix(mix(projectOf({})));
    await ready();
    engine.setPreview('c0', draft({ gain: 10 ** (-6 / 20) }));
    engine.compare('c0');
    const loudness = await matched();

    expect(loudness.down).toBe('before');
    expect(Math.abs(loudness.db + 6)).toBeLessThanOrEqual(0.05);
  });

  it("matches a compressor's draft by what measure() gives each version", async () => {
    const project = projectOf({});
    const compressed = {
      compressor: { ...createCompressor(), threshold: -30, ratio: 6, makeup: 0 }
    };
    engine.setMix(mix(project));
    await ready();
    engine.setPreview('c0', draft(compressed));
    engine.compare('c0');
    const loudness = await matched();
    const [before, after] = await Promise.all(
      [project, projectOf(compressed)].map(async p => {
        const { integrated } = await engine.measure(mix(p), { end: 4, target: 'c0' });
        return integrated;
      })
    );

    expect(loudness.before).toBe(before);
    expect(loudness.after).toBe(after);
    expect(loudness.down).toBe('before');
    expect(loudness.db).toBeCloseTo(after - before, 12);
  });

  it('measures once a burst of changes settles, and never applies a stale result', async () => {
    engine.setMix(mix(projectOf({})));
    await ready();
    engine.compare('c0');
    await matched();
    // The first measure after the burst is slow: a newer one must win
    let slowed = false;
    const original = engine.measure.bind(engine);
    const calls = [];
    const spy = vi.spyOn(engine, 'measure').mockImplementation(async (m, options) => {
      calls.push(performance.now());
      const result = await original(m, options);
      if (!slowed) {
        slowed = true;
        await wait(700);
      }
      return result;
    });
    for (let step = 1; step <= 8; step++) {
      engine.setPreview('c0', draft({ gain: 1 + step * 0.05 }));
      await wait(20);
    }
    // 300 ms after the last change: the first measure (slowed); then a newer draft
    await wait(450);
    engine.setPreview('c0', draft({ gain: 0.5 }));
    const loudness = await matched();
    await wait(800);
    spy.mockRestore();

    // One measure for the burst (Before was measured already), one for the last draft
    expect(calls).toHaveLength(2);
    expect(engine.status.get().compare.loudness).toEqual(loudness);
    expect(loudness.down).toBe('before');
    expect(Math.abs(loudness.db - 20 * Math.log10(0.5))).toBeLessThanOrEqual(0.05);
  });

  it('plays each matched version as the export renders it, with its offset', async () => {
    const project = projectOf({});
    const louder = projectOf({ gain: 10 ** (6 / 20) });
    engine.setMix(mix(project));
    await ready();
    engine.setPreview('c0', draft({ gain: 10 ** (6 / 20) }));
    engine.compare('c0');
    const { db } = await matched();
    const [beforeRender, afterRender] = await Promise.all(
      [project, louder].map(p => engine.renderOffline(mix(p), { end: 1 }))
    );

    engine.hear('before');
    const before = await played(600);
    engine.hear('after');
    const after = await played(600);
    const trim = 10 ** (db / 20);
    let bits = 0;
    let worst = 0;
    for (const block of before.slice(0, -4)) {
      expect(block.channels[0]).toEqual(
        beforeRender.getChannelData(0).subarray(block.timeline, block.timeline + 128)
      );
      bits++;
    }
    for (const block of after.slice(0, -4)) {
      const expected = afterRender.getChannelData(0).subarray(block.timeline, block.timeline + 128);
      block.channels[0].forEach(
        (value, i) => (worst = Math.max(worst, Math.abs(value - expected[i] * trim)))
      );
    }
    measures.afterAgainstRender = worst;
    expect(bits).toBeGreaterThan(100);
    expect(worst).toBeLessThan(1e-6);
  });

  it("measures the loop's part of the clip, and the whole clip when that part is under 3 s", async () => {
    const STEPS = { audioId: 'compare-steps.wav' };
    const project = projectOf(STEPS);
    engine.setMix(mix(project));
    await ready();
    engine.setPreview('c0', draft({ ...STEPS, gain: 0.5 }));
    const measured = async (start, end) =>
      (await engine.measure(mix(project), { start, end, target: 'c0' })).integrated;

    // 0.5 to 3.8 s of the clip: its loop part, 3.3 s
    engine.setLoop({ start: 0.5, end: 3.8 });
    engine.compare('c0');
    const looped = await matched();
    engine.compare(null);
    // 2.5 to 4 s of it is 1.5 s: the whole clip
    engine.setLoop({ start: 2.5, end: 6 });
    engine.compare('c0');
    const short = await matched();
    const whole = await measured(0, 4);

    expect(looped.before).toBe(await measured(0.5, 3.8));
    expect(looped.before).not.toBe(whole);
    expect(short.before).toBe(whole);
    // The draft (6 dB down) measured over the same part: Before turned down by the difference
    expect(looped.down).toBe('before');
    expect(looped.db).toBeCloseTo(looped.after - looped.before, 12);
  });

  it("matches nothing when a version is under the meter's gate (-70 LUFS)", async () => {
    engine.setMix(mix(projectOf({})));
    await ready();
    // The tone 80 dB down: every block under the gate
    engine.setPreview('c0', draft({ gain: 10 ** (-80 / 20) }));
    engine.compare('c0');
    const loudness = await matched();

    expect(loudness.state).toBe('silent');
    expect(loudness.after).toBe(-Infinity);
    expect(loudness.before).toBeGreaterThan(-70);
    expect(loudness.down).toBeNull();
    expect(loudness.db).toBe(0);
  });

  it('reports a measure that failed, and turns nothing down', async () => {
    engine.setMix(mix(projectOf({})));
    await ready();
    const failing = vi.spyOn(engine, 'measure').mockRejectedValue(new Error('No worker'));
    engine.setPreview('c0', draft({ gain: 2 }));
    engine.compare('c0');
    const loudness = await matched();
    failing.mockRestore();

    expect(loudness).toEqual({ state: 'failed', down: null, db: 0, before: null, after: null });
  });
});
