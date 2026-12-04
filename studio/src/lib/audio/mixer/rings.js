// @ts-check

import { RINGS_HEAD, RING_HEADER } from './module.js';

/**
 * The reader's side of the rings (ADR 016, section 3). The reader knows nothing of clips, loops
 * or the timeline: each ring's header asks for a window of a source's frames, and it fills it.
 * - A request is read between two equal, even readings of its sequence: that value is its
 *   generation.
 * - A window that fits the ring is filled once. A longer one slides: never past what the mixer
 *   has consumed plus the ring's frames, and from what it has consumed when that is ahead.
 * - What is written is published in one store, tagged with the generation it was written for.
 *   One read at a time per ring, so a ring's writes are in order; a read whose request changed
 *   meanwhile is dropped.
 * This file does no reading itself: `jobs()` says what to read, `complete()` takes the frames.
 */

/**
 * @typedef {Object} RingRequest
 * @property {number} generation - even; 0: never asked for
 * @property {number} source - -1: the ring is free
 * @property {number} first - source frame
 * @property {number} end - source frame, exclusive
 * @property {number} consumed - frames from `first` the mixer no longer reads
 * @property {number} frames - the ring's, at the source's channels
 * @property {number} channels
 * @property {number} data - address of its samples
 *
 * @typedef {Object} RingJob
 * @property {number} ring
 * @property {number} generation
 * @property {number} source
 * @property {number} channels
 * @property {number} frame - the first source frame to read
 * @property {number} count - frames
 */

/**
 * How the reader reads files, from what this browser has: read-only sync access handles that
 * several can hold on one file, else getFile() and a slice read with FileReaderSync, which do
 * not wait for the page's thread; a slice's arrayBuffer() only last (in Firefox it waits for it)
 * @param {{ sharedHandles: boolean, fileReaderSync: boolean }} has
 * @returns {'sync' | 'reader' | 'slice'}
 */
export const readMethod = ({ sharedHandles, fileReaderSync }) =>
  sharedHandles ? 'sync' : fileReaderSync ? 'reader' : 'slice';

/** How many rings the pool has */
export const ringCount = (/** @type {WebAssembly.Memory} */ memory, /** @type {number} */ rings) =>
  Atomics.load(new Int32Array(memory.buffer, rings, 3), 0);

/** The view to wait on: it changes, and its waiters are notified, when a request is made */
export const wakeView = (/** @type {WebAssembly.Memory} */ memory, /** @type {number} */ rings) =>
  new Int32Array(memory.buffer, rings + 8, 1);

/**
 * A ring's request as it stands, or null while the mixer is writing it
 * @param {WebAssembly.Memory} memory
 * @param {number} rings - address of the pool (the layout's)
 * @param {number} index
 * @returns {RingRequest | null}
 */
export function readRequest(memory, rings, index) {
  const at = rings + RINGS_HEAD + index * RING_HEADER;
  const ints = new Int32Array(memory.buffer, at, 16);
  const longs = new BigInt64Array(memory.buffer, at, 8);
  const generation = Atomics.load(ints, 0);
  if (generation & 1) return null;
  const request = {
    generation,
    source: Atomics.load(ints, 1),
    first: Number(Atomics.load(longs, 1)),
    end: Number(Atomics.load(longs, 2)),
    consumed: Number(Atomics.load(longs, 3)),
    data: Atomics.load(ints, 10) >>> 0,
    frames: Atomics.load(ints, 11),
    channels: Atomics.load(ints, 12)
  };
  return Atomics.load(ints, 0) === generation ? request : null;
}

/**
 * Frames written from a ring's first, and the generation (its low 24 bits) they were written for
 * @param {WebAssembly.Memory} memory
 * @param {number} rings
 * @param {number} index
 */
export function readWritten(memory, rings, index) {
  const at = rings + RINGS_HEAD + index * RING_HEADER;
  const word = Atomics.load(new BigInt64Array(memory.buffer, at, 8), 4);
  return { generation: Number((word >> 40n) & 0xffffffn), frames: Number(word & 0xffffffffffn) };
}

/**
 * @param {WebAssembly.Memory} memory
 * @param {number} rings - address of the pool
 * @param {Object} [options]
 * @param {number} [options.lowWater] - a sliding ring is refilled when fewer frames than this
 *   are written ahead of what the mixer consumed (half the ring when it is smaller)
 * @param {number} [options.chunk] - frames read at a time
 */
export function createRingFiller(memory, rings, { lowWater = 72000, chunk = 16384 } = {}) {
  /** @type {Array<{ generation: number, written: number, pending: boolean, filling: boolean, failed: boolean }>} */
  const states = [];

  return {
    /**
     * The reads worth doing now, the rings with the least ahead first
     * @returns {RingJob[]}
     */
    jobs() {
      /** @type {Array<RingJob & { ahead: number }>} */
      const jobs = [];
      const count = ringCount(memory, rings);
      for (let ring = 0; ring < count; ring++) {
        const state = (states[ring] ??= {
          generation: 0,
          written: 0,
          pending: false,
          filling: true,
          failed: false
        });
        if (state.pending) continue;
        const request = readRequest(memory, rings, ring);
        if (!request) continue;
        if (request.generation !== state.generation) {
          Object.assign(state, {
            generation: request.generation,
            written: 0,
            filling: true,
            failed: false
          });
        }
        if (request.source < 0 || state.failed) continue;

        const length = request.end - request.first;
        const fixed = length <= request.frames;
        const consumed = fixed ? 0 : request.consumed;
        // What the mixer no longer reads is not read for it
        if (state.written < consumed) state.written = consumed;
        const limit = fixed ? length : Math.min(length, consumed + request.frames);
        const room = limit - state.written;
        if (room <= 0) {
          state.filling = false;
          continue;
        }
        const ahead = state.written - consumed;
        if (!fixed && !state.filling && ahead >= Math.min(lowWater, request.frames / 2)) continue;
        state.filling = true;
        state.pending = true;
        jobs.push({
          ring,
          generation: request.generation,
          source: request.source,
          channels: request.channels,
          frame: request.first + state.written,
          count: Math.min(room, chunk),
          ahead
        });
      }
      return jobs.sort((a, b) => a.ahead - b.ahead);
    },

    /**
     * A job's frames (interleaved; fewer than asked: the rest is silence), written into its ring
     * and published. Nothing is written when the ring's request has changed since.
     * @param {RingJob} job
     * @param {Float32Array} samples
     * @returns {boolean} whether they were written
     */
    complete(job, samples) {
      const state = states[job.ring];
      state.pending = false;
      const request = readRequest(memory, rings, job.ring);
      if (!request || request.generation !== job.generation) return false;

      const ring = new Float32Array(memory.buffer, request.data, request.frames * request.channels);
      const total = job.count * request.channels;
      const given = samples.length < total ? samples : samples.subarray(0, total);
      const at = ((job.frame - request.first) % request.frames) * request.channels;
      const head = Math.min(given.length, ring.length - at);
      ring.set(given.subarray(0, head), at);
      ring.set(given.subarray(head), 0);
      for (let i = given.length; i < total; i++) ring[(at + i) % ring.length] = 0;

      state.written = job.frame - request.first + job.count;
      const at8 = rings + RINGS_HEAD + job.ring * RING_HEADER;
      Atomics.store(
        new BigInt64Array(memory.buffer, at8, 8),
        4,
        (BigInt(job.generation & 0xffffff) << 40n) | BigInt(state.written)
      );
      return true;
    },

    /**
     * A job to try again at the next pass: its source is not known yet
     * @param {RingJob} job
     */
    retry(job) {
      states[job.ring].pending = false;
    },

    /**
     * A job that could not be read: its ring stays as it is until another request
     * @param {RingJob} job
     */
    fail(job) {
      const state = states[job.ring];
      state.pending = false;
      if (state.generation === job.generation) state.failed = true;
    }
  };
}
