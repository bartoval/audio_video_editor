/**
 * The benchmark's projects for the WASM mixer: the same profiles as tools/bench/audio-engine.js
 * (worst: N sources × 4 stems from 0 to the end; spread: sources one after another, at most
 * `overlap` at once), the same 4-band EQ, clip gain 0.1, edge fades on. Every clip reads its own
 * ring buffer: synthetic stereo audio, in memory or written by a producer worker.
 */

import { RECORD, record, voiceRecords } from '../../../src/lib/audio/mixer/module.js';

export const RATE = 48000;
export const EDGE_FADE = 0.004;
const STEMS = ['drums', 'bass', 'other', 'vocals'];

export const EQ = {
  on: true,
  bands: [
    { type: 'lowshelf', frequency: 80, gain: -2, q: 0.71, on: true },
    { type: 'peaking', frequency: 120, gain: -3, q: 1.4, on: true },
    { type: 'peaking', frequency: 3000, gain: 2, q: 1, on: true },
    { type: 'highshelf', frequency: 10000, gain: 1.5, q: 0.71, on: true }
  ]
};

/**
 * The clips of a profile: { id, stem, start, seconds }
 * @param {{ profile: 'worst' | 'spread', sources: number, seconds: number, overlap?: number }} options
 */
export function profileClips({ profile, sources, seconds, overlap = 8 }) {
  if (profile === 'spread') {
    return Array.from({ length: sources }, (_, source) => ({
      id: `clip-${String(source).padStart(4, '0')}`,
      stem: source % STEMS.length,
      start: (source * seconds) / overlap,
      seconds
    }));
  }
  return Array.from({ length: sources * STEMS.length }, (_, index) => ({
    id: `clip-${String(index).padStart(4, '0')}`,
    stem: index % STEMS.length,
    start: 0,
    seconds
  }));
}

/** Seconds from the first clip's start to the last one's end */
export const projectLength = clips => Math.max(...clips.map(clip => clip.start + clip.seconds));

/**
 * A stem's sound, `frames` long, interleaved stereo: the benchmark's synthesis
 * @param {number} stem
 * @param {number} frames
 */
export function stemTable(stem, frames) {
  const table = new Float32Array(frames * 2);
  let seed = 1 + stem;
  for (let frame = 0; frame < frames; frame++) {
    const t = frame / RATE;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const noise = seed / 2 ** 31 - 1;
    const value = [
      t % 0.5 < 0.05 ? noise * 0.8 : noise * 0.05,
      0.5 * Math.sin(2 * Math.PI * 55 * t),
      0.2 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t)),
      0.3 * Math.sin(2 * Math.PI * (440 + 6 * Math.sin(2 * Math.PI * 5 * t)) * t)
    ][stem];
    table[frame * 2] = value;
    table[frame * 2 + 1] = value;
  }
  return table;
}

/**
 * The plan in a mixer: one ring voice per clip, the voices summed in the order of their ids
 * @param {import('../../../src/lib/audio/mixer/module.js').MixerInstance} instance - init'ed
 * @param {import('../../../src/lib/audio/mixer/module.js').Heap} heap
 * @param {Array<{ id: string, stem: number, start: number, seconds: number }>} clips
 * @param {{ eq: boolean, ringFrames: number }} options
 * @returns {Array<{ pointer: number, countIndex: number, stem: number, start: number, frames: number }>}
 */
export function planRings(instance, heap, clips, { eq, ringFrames }) {
  const sorted = [...clips].sort((a, b) => (a.id < b.id ? -1 : 1));
  const records = [record(RECORD.EDGE, -1, [EDGE_FADE])];
  const rings = sorted.map((clip, order) => {
    const pointer = heap.alloc(ringFrames * 8);
    const count = heap.alloc(4);
    const frames = Math.round(clip.seconds * RATE);
    records.push(
      ...voiceRecords(order, {
        start: clip.start,
        offset: 0,
        length: frames,
        duration: clip.seconds,
        muted: false,
        order,
        gain: 0.1,
        pan: 0,
        fades: { in: 0, out: 0, inCurve: 'log', outCurve: 'log' },
        eq: eq ? EQ : null,
        solo: null
      }),
      record(RECORD.VOICE_SOURCE, order, [pointer, 2, 0, ringFrames, count, 1])
    );
    return {
      pointer,
      countIndex: count / 4,
      stem: clip.stem,
      start: Math.round(clip.start * RATE),
      frames
    };
  });
  instance.apply(heap, records);
  return rings;
}

/** Every ring filled with its stem and marked written to the end: audio already in memory */
export function fillRings(memory, rings, ringFrames, tables) {
  const counts = new Int32Array(memory.buffer);
  for (const ring of rings) {
    new Float32Array(memory.buffer, ring.pointer, ringFrames * 2).set(tables[ring.stem]);
    Atomics.store(counts, ring.countIndex, 0x7fffffff);
  }
}
