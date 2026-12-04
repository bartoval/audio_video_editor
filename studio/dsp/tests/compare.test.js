/**
 * A compared clip's two voices in the module (ADR 017 §3): the level record (heard or not, an
 * equal-power fade over 20 ms; the match's trim) and an audition of both versions in sync.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  BLOCK,
  OfflineMixer,
  RECORD,
  copySource,
  levelRecord,
  record,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(
  readFileSync(path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm'))
);
const RATE = 48000;
const FADE = 0.02 * RATE;

/** 2 s of a stereo tone, louder on the left */
const LENGTH = 2 * RATE;
const left = Float32Array.from(
  { length: LENGTH },
  (_, i) => 0.5 * Math.sin((2 * Math.PI * 440 * i) / RATE)
);
const right = left.map(value => value * 0.5);

/**
 * A mixer with the tone in memory and `voices` voices playing it (as a compared clip's), each
 * with these fields; `play` sends a play from 0 or an audition (of voice 0, with voice 1 when
 * `twin`)
 */
function mixerOf(
  voices,
  { eq = null, gain = 1, levels = [], play = 'timeline', twin = false } = {}
) {
  const mixer = new OfflineMixer(module, { sampleRate: RATE, maxBytes: LENGTH * 8 + (64 << 20) });
  const address = copySource(mixer.heap, mixer.memory, {
    numberOfChannels: 2,
    length: LENGTH,
    getChannelData: channel => (channel ? right : left)
  });
  const records = [record(RECORD.EDGE, -1, [0])];
  for (let slot = 0; slot < voices; slot++) {
    records.push(
      ...(levels[slot] ? [levelRecord(slot, levels[slot])] : []),
      ...voiceRecords(slot, {
        start: 0,
        offset: 0,
        length: LENGTH,
        duration: LENGTH / RATE,
        muted: false,
        order: 0,
        gain,
        pan: 0,
        fades: { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' },
        eq,
        solo: null
      }),
      sourceRecord(slot, address, 2, LENGTH, true)
    );
  }
  records.push(
    play === 'timeline'
      ? record(RECORD.PLAY, -1, [0], 0)
      : record(RECORD.AUDITION_PLAY, 0, [0, twin ? 2 : 0], 0)
  );
  mixer.apply(records);
  return mixer;
}

/** `blocks` blocks of output, left channel; `at(block)` may send records before a block */
function run(mixer, blocks, at = () => {}) {
  const out = new Float32Array(blocks * BLOCK);
  for (let block = 0; block < blocks; block++) {
    at(block, mixer);
    out.set(mixer.instance.process(block * BLOCK)[0], block * BLOCK);
  }
  return out;
}

const EQ = { on: true, bands: [{ type: 'peaking', frequency: 440, gain: 6, q: 1, on: true }] };

describe('a compared clip in the mixer', () => {
  it('plays the heard version alone, bit for bit, the other running unheard', () => {
    const alone = run(mixerOf(1, { eq: EQ }), 100);
    const compared = run(
      mixerOf(2, {
        eq: EQ,
        levels: [
          { heard: true, trim: 0 },
          { heard: false, trim: 0 }
        ]
      }),
      100
    );

    expect(compared).toEqual(alone);
  });

  it('fades a version out along an equal-power curve over 20 ms, and trims it exactly', () => {
    const alone = run(mixerOf(1), 60);
    const swap = 20;
    const faded = run(mixerOf(1), 60, (block, mixer) => {
      if (block === swap) mixer.apply([levelRecord(0, { heard: false, trim: 0 })]);
    });
    const trimmed = run(mixerOf(1, { levels: [{ heard: true, trim: -6 }] }), 20);

    let worst = 0;
    for (let k = 0; k < FADE + BLOCK; k++) {
      const i = swap * BLOCK + k;
      if (Math.abs(alone[i]) < 1e-3) continue;
      const expected = k < FADE ? Math.cos((Math.PI / 2) * ((k + 1) / FADE)) : 0;
      worst = Math.max(worst, Math.abs(faded[i] / alone[i] - expected));
    }
    let trim = 0;
    for (let i = 0; i < trimmed.length; i++) {
      if (Math.abs(alone[i]) < 1e-3) continue;
      trim = Math.max(trim, Math.abs(trimmed[i] / alone[i] - 10 ** (-6 / 20)));
    }

    expect(faded.subarray(0, swap * BLOCK)).toEqual(alone.subarray(0, swap * BLOCK));
    expect(worst).toBeLessThan(1e-6);
    expect(faded.subarray((swap + 8) * BLOCK).every(value => value === 0)).toBe(true);
    expect(trim).toBeLessThan(1e-6);
  });

  it('swaps two versions at a constant power: their gains squared add up to 1', () => {
    // Two versions of different gain; at the swap one fades out as the other fades in
    const mixer = mixerOf(2, {
      levels: [
        { heard: true, trim: 0 },
        { heard: false, trim: 0 }
      ]
    });
    const swap = 10;
    const out = run(mixer, 40, (block, m) => {
      if (block === swap) {
        m.apply([
          levelRecord(0, { heard: false, trim: 0 }),
          levelRecord(1, { heard: true, trim: 0 })
        ]);
      }
    });
    const alone = run(mixerOf(1), 40);
    let worst = 0;
    for (let k = 0; k < FADE; k++) {
      const i = swap * BLOCK + k;
      if (Math.abs(alone[i]) < 1e-3) continue;
      const t = (k + 1) / FADE;
      const expected = Math.cos((Math.PI / 2) * t) + Math.sin((Math.PI / 2) * t);
      worst = Math.max(worst, Math.abs(out[i] / alone[i] - expected));
    }

    expect(worst).toBeLessThan(1e-6);
    expect(out.subarray((swap + 8) * BLOCK)).toEqual(alone.subarray((swap + 8) * BLOCK));
  });

  it('auditions both versions in sync: the heard one alone, then the other after a swap', () => {
    const alone = run(mixerOf(1, { play: 'audition', eq: EQ }), 30);
    const levels = [
      { heard: true, trim: 0 },
      { heard: false, trim: -3 }
    ];
    const both = run(mixerOf(2, { play: 'audition', twin: true, eq: EQ, levels }), 30);
    const swapped = run(
      mixerOf(2, { play: 'audition', twin: true, eq: EQ, levels }),
      30,
      (block, m) => {
        if (block === 10) {
          m.apply([
            levelRecord(0, { heard: false, trim: 0 }),
            levelRecord(1, { heard: true, trim: -3 })
          ]);
        }
      }
    );

    expect(both).toEqual(alone);
    // After the swap: the other version, 3 dB down, at the same place in the clip
    let worst = 0;
    for (let i = 20 * BLOCK; i < 30 * BLOCK; i++) {
      if (Math.abs(alone[i]) < 1e-3) continue;
      worst = Math.max(worst, Math.abs(swapped[i] / alone[i] - 10 ** (-3 / 20)));
    }
    expect(worst).toBeLessThan(1e-6);
  });
});
