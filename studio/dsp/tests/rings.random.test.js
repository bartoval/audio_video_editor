/**
 * The rings under random use (ADR 016, stage 3), seeded: sequences of play, pause, seek, loops
 * turned on, moved and off, clips added, moved, trimmed, given another source, muted and removed,
 * auditions, with a simulated reader of random latency that sometimes stalls (rig.js).
 * In every block: no poison in the output; the reference's bits wherever nothing was starved;
 * no generation goes back. After each sequence: every ring is free again.
 *
 * RINGS_SEQUENCES sets how many run (2000 by default) and RINGS_SEED the first one; a failure
 * names its seed. What ran is written to dsp/build/rings-random.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { RECORD, record } from '../../src/lib/audio/mixer/module.js';
import { createRig } from './rig.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(
  readFileSync(path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm'))
);
const SEQUENCES = Number(process.env.RINGS_SEQUENCES ?? 2000);

/** mulberry32: the same numbers for a seed */
const random = seed => () => {
  seed = (seed + 0x6d2b79f5) | 0;
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32;
};

const noise = seed => (channel, frame) => {
  let x = (frame * 2654435761 + seed * 40503 + channel * 9176) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 2246822519) >>> 0;
  x ^= x >>> 13;
  return (x / 2 ** 32 - 0.5) * 0.5;
};

/**
 * One sequence on the rig: its operations, each followed by some blocks
 * @param {ReturnType<typeof createRig>} rig
 * @param {number} seed
 * @param {string[]} log - what it did, for a failure
 */
function sequence(rig, seed, log) {
  const next = random(seed);
  const int = (low, high) => low + Math.floor(next() * (high - low + 1));
  const pick = list => list[int(0, list.length - 1)];
  const chance = share => next() < share;

  // Most readers keep up; some are slow, and some stall for a while
  const slow = chance(0.15) ? int(3, 12) : int(0, 2);
  rig.reset(() => int(0, slow));

  const sources = Array.from({ length: int(2, 5) }, (_, index) => {
    const channels = pick([1, 2, 2, 2, 6]);
    const frames = chance(0.4) ? int(300, 1900) : int(6000, 50000);
    return { index: rig.addSource(channels, frames, noise(seed * 7 + index)), frames };
  });
  /** @type {Map<number, object>} */
  const voices = new Map();
  const place = slot => {
    const source = pick(sources);
    const offset = chance(0.5) ? 0 : int(0, Math.floor(source.frames / 2));
    const voice = {
      source: chance(0.05) ? null : source.index,
      start: int(0, 20000),
      offset,
      length: int(1, source.frames - offset),
      gain: 0.2 + next() * 0.8,
      pan: next() * 2 - 1,
      muted: chance(0.1),
      order: slot,
      fades: chance(0.3)
        ? {
            in: next() * 0.02,
            out: next() * 0.02,
            inCurve: pick(['linear', 'log', 's']),
            outCurve: 'log'
          }
        : undefined,
      eq: chance(0.3)
        ? {
            on: true,
            bands: [{ type: 'peaking', frequency: 500 + next() * 4000, gain: 6, q: 1.5, on: true }]
          }
        : null
    };
    voices.set(slot, voice);
    rig.voice(slot, voice);
    return voice;
  };
  for (let slot = 0; slot < int(2, 7); slot++) place(slot);
  if (chance(0.5)) rig.send([record(RECORD.EDGE, -1, [0.004])]);

  const ops = {
    play: () => rig.play(int(0, 30000), int(4, 40) * 128),
    pause: () => rig.pause(int(0, 30000)),
    resume: () => {
      const at = Math.max(0, rig.link.status().timelineFrame - int(0, 400));
      rig.pause(at);
      rig.run(int(2, 5));
      rig.play(at);
    },
    loop: () => {
      const start = int(0, 20000);
      rig.loop({ start, end: start + (chance(0.5) ? int(64, 1800) : int(2500, 12000)) });
    },
    unloop: () => rig.loop(null),
    add: () => place(voices.size ? Math.max(...voices.keys()) + 1 : 0),
    move: () => {
      if (!voices.size) return;
      const slot = pick([...voices.keys()]);
      const voice = { ...voices.get(slot), start: int(0, 20000) };
      voices.set(slot, voice);
      rig.voice(slot, voice);
    },
    change: () => voices.size && place(pick([...voices.keys()])),
    mute: () => {
      if (!voices.size) return;
      const slot = pick([...voices.keys()]);
      const voice = { ...voices.get(slot), muted: !voices.get(slot).muted };
      voices.set(slot, voice);
      rig.voice(slot, voice);
    },
    mix: () => {
      if (!voices.size) return;
      const slot = pick([...voices.keys()]);
      rig.send([record(RECORD.VOICE_MIX, slot, [next(), next() * 2 - 1])]);
    },
    remove: () => {
      if (!voices.size) return;
      const slot = pick([...voices.keys()]);
      voices.delete(slot);
      rig.remove(slot);
    },
    audition: () => {
      if (!voices.size) return;
      const slot = pick([...voices.keys()]);
      rig.audition(slot, int(0, voices.get(slot).length - 1), int(4, 40) * 128);
    },
    unaudition: () => rig.stopAudition(),
    stall: () => {
      rig.reader.paused = true;
      rig.run(int(1, 40));
      rig.reader.paused = false;
    }
  };
  const names = [
    ...Array(6).fill('play'),
    ...Array(3).fill('pause'),
    ...Array(3).fill('resume'),
    ...Array(4).fill('loop'),
    'unloop',
    ...Array(2).fill('add'),
    ...Array(3).fill('move'),
    ...Array(2).fill('change'),
    'mute',
    ...Array(2).fill('mix'),
    'remove',
    ...Array(2).fill('audition'),
    'unaudition',
    'stall'
  ];

  ops.play();
  rig.run(int(1, 30));
  for (let step = 0; step < int(8, 30); step++) {
    const name = pick(names);
    log.push(name);
    ops[name]();
    rig.run(int(1, 40));
  }

  // Everything stops: no ring may stay held
  for (const slot of voices.keys()) rig.remove(slot);
  rig.stopAudition();
  rig.pause(0);
  const { status } = rig.run(6).blocks.at(-1);
  if (status.ringsFree !== status.rings) {
    throw new Error(`${status.rings - status.ringsFree} rings still held after everything stopped`);
  }
}

describe('rings under random use', () => {
  it(`keeps its invariants over ${SEQUENCES} seeded sequences`, { timeout: 600000 }, () => {
    const rig = createRig(module);
    for (let seed = Number(process.env.RINGS_SEED ?? 1); seed <= SEQUENCES; seed++) {
      const log = [];
      try {
        sequence(rig, seed, log);
      } catch (error) {
        throw new Error(`Seed ${seed}, after ${log.join(', ')}: ${error.message}`, {
          cause: error
        });
      }
    }

    const { blocks, compared, starved, requests, reads, dropped } = rig.stats;
    // What ran: blocks, those equal to the reference bit for bit, those with starved frames
    mkdirSync(path.join(here, '..', 'build'), { recursive: true });
    writeFileSync(
      path.join(here, '..', 'build', 'rings-random.json'),
      JSON.stringify({ sequences: SEQUENCES, ...rig.stats }, null, 2)
    );
    // Most of what played was not starved, so it was compared; and starvation did happen
    expect(compared / blocks).toBeGreaterThan(0.5);
    expect(starved).toBeGreaterThan(0);
    expect(dropped).toBeGreaterThan(0);
  });
});
