/**
 * The rings (ADR 016, section 3) in Node, on src/lib/audio/mixer/mixer.wasm as committed, with a
 * simulated reader (rig.js). Ring memory the mixer may not read holds NaN: no scenario here may
 * put it in the output; where nothing is starved the output is the reference's, bit for bit.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { AUDITION, BLOCK, TRANSPORT, ringSourceRecord } from '../../src/lib/audio/mixer/module.js';
import { createRig } from './rig.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const bytes = readFileSync(
  path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm')
);

/** Same numbers on every run, different per seed and channel */
const noise = seed => (channel, frame) => {
  let x = (frame * 2654435761 + seed * 40503 + channel * 9176) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 2246822519) >>> 0;
  x ^= x >>> 13;
  return (x / 2 ** 32 - 0.5) * 0.8;
};
/** A constant: any jump in its gain is a step in the output */
const level = value => () => value;

/** The largest step between two frames of a signal */
const largestStep = signal =>
  signal.reduce((max, value, i) => (i ? Math.max(max, Math.abs(value - signal[i - 1])) : 0), 0);
/** The step of a 4 ms fade (192 frames) of a constant */
const FADE_STEP = value => value / 192 + 1e-6;

describe('rings', () => {
  it('plays a clip that fits a ring and one that slides through it, as from memory', () => {
    const rig = createRig(bytes, { latency: () => 1 });
    const short = rig.addSource(2, 1500, noise(1));
    const long = rig.addSource(2, 40000, noise(2));
    rig.voice(0, { source: short, start: 0, length: 1500 });
    rig.voice(1, { source: long, start: 300, length: 40000, gain: 0.5, pan: 0.3 });
    rig.play(0);
    rig.run(8);
    // One request each: the short one filled once, the long one sliding
    const held = rig.requests().filter(request => request.source >= 0);
    expect(held.map(({ first, end }) => [first, end]).sort((a, b) => a[1] - b[1])).toEqual([
      [0, 1500],
      [0, 40000]
    ]);
    const { left, blocks } = rig.run(352);
    const { status } = blocks.at(-1);

    expect(status.underruns).toBe(0);
    expect(status.starts).toBe(1);
    expect(rig.stats.compared).toBe(360);
    expect(left.some(value => value !== 0)).toBe(true);
    // Both clips are over: their rings are free again
    expect(status.ringsFree).toBe(status.rings);
  });

  it('starts a play only once its rings are primed, and past its limit without them', () => {
    const rig = createRig(bytes);
    const source = rig.addSource(2, 40000, level(0.5));
    rig.voice(0, { source, start: 0, length: 40000 });
    rig.reader.paused = true;
    rig.play(0, 10 * BLOCK);
    const waiting = rig.run(10);
    expect(waiting.blocks.every(({ status }) => status.transport === TRANSPORT.WAITING)).toBe(true);

    const started = rig.run(4);
    expect(started.blocks[0].status).toMatchObject({ transport: TRANSPORT.PLAYING, silenced: 1 });
    expect(started.left.every(value => value === 0)).toBe(true);

    // Its audio comes: it fades in over 4 ms, no step
    rig.reader.paused = false;
    const { left, blocks } = rig.run(6);
    expect(left.at(-1)).toBe(0.5);
    expect(largestStep([0, ...left])).toBeLessThan(FADE_STEP(0.5));
    expect(blocks.at(-1).status.underruns).toBeGreaterThan(0);
  });

  it('waits for a voice whose audio is loading, not for one whose audio will not come', () => {
    const rig = createRig(bytes);
    const source = rig.addSource(2, 40000, level(0.5));
    rig.voice(0, { source, start: 0, length: 40000 });
    rig.voice(1, { source: null, start: 0, length: 40000 });
    rig.play(0, 10 * BLOCK);
    const waiting = rig.run(4);
    expect(waiting.blocks.every(({ status }) => status.transport === TRANSPORT.WAITING)).toBe(true);

    // Its audio is missing: the play starts at once, without it, and the other voice is heard
    rig.send([ringSourceRecord(1, null, true)]);
    const { blocks, left } = rig.run(4);
    expect(blocks[0].status).toMatchObject({ transport: TRANSPORT.PLAYING, silenced: 0 });
    expect(left.at(-1)).toBe(0.5);
    expect(blocks.at(-1).status.underruns).toBe(0);
  });

  // A source of 8 channels has rings of a quarter of the frames (2048 here): narrower than this
  // priming and this margin together, which then take a half and a quarter of it
  it.each([
    [2, {}],
    [8, { ringSamples: 16384, priming: 2048, margin: 1024 }]
  ])(
    'resumes within a block where it stands, from what its rings keep behind the playhead (%i channels)',
    (channels, options) => {
      const rig = createRig(bytes, options);
      const source = rig.addSource(channels, 40000, noise(3));
      rig.voice(0, { source, start: 0, length: 40000 });
      rig.play(0);
      const { blocks } = rig.run(100);
      const stand = blocks.at(-1).status.timelineFrame - 100;
      const requests = rig.stats.requests;

      rig.pause(stand);
      rig.run(4);
      rig.reader.paused = true;
      rig.play(stand);
      const [first] = rig.run(1).blocks;

      expect(first.status.transport).toBe(TRANSPORT.PLAYING);
      expect(first.info.timeline).toBe(stand);
      expect(rig.stats.requests).toBe(requests);
    }
  );

  // A sliding ring's frames below the highest it consumed may hold later audio already: a step
  // back is read from it only above that, else from a fresh ring. Overwritten frames are valid
  // audio, so only the reference's bits can tell
  it('steps back under the margin twice in a row, the reader at its write limit', () => {
    const rig = createRig(bytes);
    const source = rig.addSource(2, 40000, noise(9));
    rig.voice(0, { source, start: 0, length: 40000 });
    rig.play(0);
    rig.run(100);
    const steps = [];
    for (const back of [200, 200, 200, 255, 100, 255]) {
      const requests = rig.stats.requests;
      rig.play(Math.max(0, rig.link.status().timelineFrame - back));
      rig.run(1);
      steps.push(rig.stats.requests - requests);
    }
    const { blocks } = rig.run(40);

    // Some steps reuse the ring, some take a fresh one; all sound as the reference does
    expect(steps).toContain(0);
    expect(steps.some(count => count > 0)).toBe(true);
    expect(blocks.at(-1).status.underruns).toBe(0);
    expect(rig.stats.compared).toBe(rig.stats.blocks);
  });

  it('seeks while it plays and while it stands, on fresh rings', () => {
    const rig = createRig(bytes, { latency: () => 2 });
    const a = rig.addSource(2, 60000, noise(4));
    const b = rig.addSource(1, 60000, noise(5));
    rig.voice(0, { source: a, start: 0, length: 60000 });
    rig.voice(1, { source: b, start: 1000, length: 50000, pan: -0.5 });
    rig.play(0);
    rig.run(60);
    rig.play(30000);
    rig.run(60);
    rig.pause(12345);
    rig.run(10);
    rig.play(12345);
    const { blocks } = rig.run(60);

    expect(blocks.at(-1).status).toMatchObject({ underruns: 0, starts: 3 });
    expect(rig.stats.compared).toBe(rig.stats.blocks);
  });

  it('wraps a short loop on the sample from a window filled once, as often as it likes', () => {
    const rig = createRig(bytes, { latency: () => 1 });
    const source = rig.addSource(2, 60000, noise(6));
    rig.voice(0, { source, start: 0, length: 60000 });
    rig.loop({ start: 5000, end: 5600 });
    rig.play(4800);
    rig.run(20);
    const requests = rig.stats.requests;
    const { blocks } = rig.run(400);

    // A wrap inside a block splits it; one at a block's end makes the next block start the loop
    const inside = blocks.filter(({ info }) => info.split < BLOCK);
    const between = blocks.filter(
      ({ info }, i) => i && info.timeline === 5000 && blocks[i - 1].info.timeline + BLOCK === 5600
    );
    expect(inside.length + between.length).toBe(Math.floor((400 * BLOCK) / 600));
    expect(inside.every(({ info }) => info.after === 5000)).toBe(true);
    // The frame before a wrap is the loop's last, the one after it its first
    expect(inside[0].info.timeline + inside[0].info.split).toBe(5600);
    expect(blocks.at(-1).status.underruns).toBe(0);
    expect(rig.stats.requests).toBe(requests);
    expect(rig.stats.compared).toBe(rig.stats.blocks);
  });

  it('wraps a loop longer than a ring on fresh rings, primed before each wrap', () => {
    const rig = createRig(bytes, { latency: () => 2 });
    const a = rig.addSource(2, 60000, noise(7));
    const b = rig.addSource(2, 60000, noise(8));
    rig.voice(0, { source: a, start: 0, length: 60000 });
    rig.voice(1, { source: b, start: 4000, length: 30000, gain: 0.7 });
    rig.loop({ start: 3000, end: 9000 });
    rig.play(2000);
    const { blocks } = rig.run(400);

    expect(blocks.filter(({ info }) => info.split < BLOCK).length).toBe(8);
    expect(blocks.at(-1).status.underruns).toBe(0);
    expect(rig.stats.compared).toBe(rig.stats.blocks);
  });

  it('fades the loop out before its end and in after its start', () => {
    const rig = createRig(bytes);
    const source = rig.addSource(2, 60000, level(0.5));
    rig.voice(0, { source, start: 0, length: 60000 });
    rig.loop({ start: 1280, end: 3840 });
    rig.play(0);
    const { left } = rig.run(80);
    // The frame the loop wraps at: 3840 frames after the first one heard
    const wrap = left.findIndex(value => value !== 0) + 3840;

    // Down to 1/192 at the loop's last frame, up from 1/192 at its first
    expect(left[wrap - 193]).toBe(0.5);
    expect(left[wrap - 1]).toBeCloseTo(0.5 / 192, 6);
    expect(left[wrap]).toBeCloseTo(0.5 / 192, 6);
    expect(left[wrap + 190]).toBeCloseTo((0.5 * 191) / 192, 6);
    expect(left[wrap + 191]).toBe(0.5);
    expect(largestStep(left.slice(wrap - 400))).toBeLessThan(FADE_STEP(0.5));
  });

  it('follows a loop turned on, moved and turned off while it plays', () => {
    const rig = createRig(bytes, { latency: () => 1 });
    const source = rig.addSource(2, 80000, noise(9));
    rig.voice(0, { source, start: 0, length: 80000 });
    rig.play(0);
    rig.run(30);
    rig.loop({ start: 4000, end: 4800 });
    rig.run(60);
    rig.loop({ start: 4000, end: 12000 });
    rig.run(120);
    rig.loop(null);
    const { blocks } = rig.run(120);

    expect(blocks.at(-1).status.timelineFrame).toBeGreaterThan(12000);
    expect(blocks.at(-1).status.underruns).toBe(0);
    expect(rig.stats.compared).toBe(rig.stats.blocks);
  });

  it('fades a starved voice out before its last frame and back in, without a step', () => {
    const rig = createRig(bytes);
    const source = rig.addSource(2, 80000, level(0.5));
    rig.voice(0, { source, start: 0, length: 80000 });
    rig.play(0);
    const before = rig.run(20).blocks.at(-1).status.timelineFrame;
    rig.reader.paused = true;
    const stalled = rig.run(60);
    rig.reader.paused = false;
    const recovered = rig.run(20);
    const all = [...stalled.left, ...recovered.left];

    expect(stalled.left[0]).toBe(0.5);
    expect(stalled.left.at(-1)).toBe(0);
    expect(recovered.left.at(-1)).toBe(0.5);
    expect(largestStep(all)).toBeLessThan(FADE_STEP(0.5));
    expect(recovered.blocks.at(-1).status.underruns).toBeGreaterThan(0);
    // Time went on: it did not wait for the reader
    expect(recovered.blocks.at(-1).status.timelineFrame).toBe(before + 80 * BLOCK);
  });

  it('moves a sounding clip after a fade-out, and brings it back in at its new place', () => {
    const rig = createRig(bytes);
    const source = rig.addSource(2, 80000, level(0.5));
    rig.voice(0, { source, start: 0, length: 40000 });
    rig.play(0);
    rig.run(30);
    rig.voice(0, { source, start: 0, offset: 30000, length: 40000 });
    const { left } = rig.run(30);

    expect(left.some(value => value === 0)).toBe(true);
    expect(left.at(-1)).toBe(0.5);
    expect(largestStep([0.5, ...left])).toBeLessThan(FADE_STEP(0.5));
  });

  it('brings in a clip added under the playhead, and one that changes its source, without a step', () => {
    const rig = createRig(bytes);
    const a = rig.addSource(2, 80000, level(0.5));
    const b = rig.addSource(2, 80000, level(0.25));
    rig.voice(0, { source: a, start: 0, length: 80000 });
    rig.play(0);
    rig.run(20);
    rig.voice(1, { source: b, start: 0, length: 80000 });
    const added = rig.run(20);
    // Its own fade-in and its audio's arriving: two ramps at most, never a step
    expect(added.left.at(-1)).toBe(0.75);
    expect(largestStep([0.5, ...added.left])).toBeLessThan(2 * FADE_STEP(0.25));

    rig.voice(0, { source: b, start: 0, length: 80000 });
    const changed = rig.run(20);
    expect(changed.left.at(-1)).toBe(0.5);
    expect(largestStep([0.75, ...changed.left])).toBeLessThan(2 * FADE_STEP(0.5));
  });

  it('leaves a voice silent when the pool has no ring for it, until one is added', () => {
    const rig = createRig(bytes, { rings: 1 });
    const a = rig.addSource(2, 80000, level(0.5));
    const b = rig.addSource(2, 80000, level(0.25));
    rig.voice(0, { source: a, start: 0, length: 80000 });
    rig.voice(1, { source: b, start: 0, length: 80000 });
    rig.play(0, 4 * BLOCK);
    const short = rig.run(20);
    expect(short.blocks.at(-1).status).toMatchObject({ rings: 1, ringsFree: 0, ringsWanted: 1 });
    expect(short.left.at(-1)).toBe(0.5);

    rig.addRings(2);
    const { left, blocks } = rig.run(20);
    expect(blocks.at(-1).status).toMatchObject({ rings: 3, ringsFree: 1, ringsWanted: 0 });
    expect(left.at(-1)).toBe(0.75);
    expect(largestStep([0.5, ...left])).toBeLessThan(FADE_STEP(0.25));
  });

  it("auditions a clip from its voice's ring when it fits one, from its own when it slides", () => {
    const rig = createRig(bytes, { latency: () => 1 });
    const short = rig.addSource(2, 1800, noise(10));
    const long = rig.addSource(2, 30000, noise(11));
    rig.voice(0, { source: short, start: 0, length: 1800 });
    rig.voice(1, { source: long, start: 0, length: 30000 });
    rig.run(4);
    const standing = rig.link.status().ringsFree;

    rig.audition(0, 200);
    const shared = rig.run(20);
    expect(shared.blocks[2].status.ringsFree).toBe(standing);
    expect(shared.blocks.at(-1).status.audition).toBe(AUDITION.ENDED);

    rig.audition(1, 20000);
    const own = rig.run(30);
    expect(own.blocks[4].status).toMatchObject({
      audition: AUDITION.AUDITIONING,
      ringsFree: standing - 1
    });
    rig.stopAudition();
    expect(rig.run(2).blocks.at(-1).status.ringsFree).toBe(standing);
    expect(rig.stats.compared).toBe(rig.stats.blocks);
  });

  it.each([
    [1, 16384],
    [2, 8192],
    [6, 2048],
    [8, 2048]
  ])(
    'gives a source of %i channels rings of %i frames, and plays it as from memory',
    (channels, frames) => {
      const rig = createRig(bytes, { latency: () => 1, ringSamples: 16384 });
      const source = rig.addSource(channels, 30000, noise(20 + channels));
      rig.voice(0, { source, start: 0, length: 30000, pan: 0.2 });
      rig.play(0);
      const { blocks } = rig.run(200);

      expect(rig.requests().find(request => request.source === source).frames).toBe(frames);
      expect(blocks.at(-1).status.underruns).toBe(0);
      expect(rig.stats.compared).toBe(200);
    }
  );

  it('has every ring free again once nothing plays, and no generation ever went back', () => {
    const rig = createRig(bytes, { latency: () => 1 });
    const a = rig.addSource(2, 60000, noise(12));
    const b = rig.addSource(2, 1000, noise(13));
    for (let slot = 0; slot < 6; slot++) {
      rig.voice(slot, {
        source: slot % 2 ? b : a,
        start: slot * 500,
        length: slot % 2 ? 1000 : 50000
      });
    }
    rig.loop({ start: 1000, end: 7000 });
    rig.play(0);
    rig.audition(0, 100);
    rig.run(200);
    rig.voice(2, { source: a, start: 2000, offset: 5000, length: 30000 });
    rig.run(50);
    for (let slot = 0; slot < 6; slot++) rig.remove(slot);
    rig.pause(0);
    const { blocks } = rig.run(6);

    expect(blocks.at(-1).status.ringsFree).toBe(blocks.at(-1).status.rings);
    expect(rig.requests().every(request => request.source === -1)).toBe(true);
  });
});
