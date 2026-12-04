/**
 * Seeded random use of the rings (ADR 016, stage 3), for the rig of rig.js: play, pause, seek,
 * loops turned on, moved and off, clips added, moved, trimmed, given another source, muted and
 * removed, auditions, steps back under the margin a sliding ring keeps, and a reader that
 * sometimes stalls. The rig checks every block; a sequence
 * ends with everything stopped and every ring free again.
 */
import { RECORD, record } from '../../src/lib/audio/mixer/module.js';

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
 * @param {ReturnType<typeof import('./rig.js').createRig>} rig
 * @param {number} seed
 * @param {string[]} log - what it did, for a failure
 */
export async function runSequence(rig, seed, log) {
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
  // A reader on another thread has the sources before anything plays
  await rig.ready();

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
    // Steps back in a row, each under the margin (the rig's: 256 frames), once the reader has
    // filled the rings to their limit: some fall within what the ring keeps, some below it
    backsteps: () => {
      rig.run(int(4, 12));
      for (let step = int(2, 5); step > 0; step--) {
        rig.play(Math.max(0, rig.link.status().timelineFrame - int(1, 255)));
        rig.run(int(0, 2));
      }
    },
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
    ...Array(2).fill('backsteps'),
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
