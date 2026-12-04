/**
 * Part B.3: the producer. A plain Worker writes each clip's audio into its ring in the mixer's
 * shared memory, ahead of the playhead the mixer publishes with Atomics, and publishes how far it
 * wrote (Atomics.store); the mixer reads only what is written. Single producer, single consumer.
 */
import { stemTable } from './plan.js';

/** Frames left unwritten ahead of what the mixer reads: the ring never overtakes it */
const GUARD = 8192;

self.onmessage = ({ data: { memory, rings, statusAddress, ringFrames, from } }) => {
  const tableFrames = 1 << 18;
  const tables = [0, 1, 2, 3].map(stem => stemTable(stem, tableFrames));
  const shared = new Int32Array(memory.buffer);
  const mask = ringFrames - 1;
  // Frames written per clip; before `from` nothing is read, so it counts as written
  const written = rings.map(ring => Math.min(ring.frames, Math.max(0, from - ring.start)));
  rings.forEach((ring, index) => Atomics.store(shared, ring.countIndex, written[index]));

  let busy = 0;
  let passes = 0;

  /** Every ring up to `ringFrames - GUARD` frames past the playhead (or to its clip's end) */
  const fill = playhead => {
    const begun = performance.now();
    const view = new Float32Array(memory.buffer);
    rings.forEach((ring, index) => {
      const target = Math.min(ring.frames, Math.max(0, playhead - ring.start) + ringFrames - GUARD);
      let frame = written[index];
      if (frame >= target) return;
      const table = tables[ring.stem];
      while (frame < target) {
        const slot = frame & mask;
        const at = frame % tableFrames;
        const count = Math.min(target - frame, ringFrames - slot, tableFrames - at);
        view.set(table.subarray(at * 2, (at + count) * 2), ring.pointer / 4 + slot * 2);
        frame += count;
      }
      written[index] = frame;
      Atomics.store(shared, ring.countIndex, frame);
    });
    busy += performance.now() - begun;
    passes++;
  };

  fill(from);
  self.postMessage({ ready: true });

  // Then, as the playhead moves: wake on its change (or every 10 ms), fill, report each second
  let reported = performance.now();
  const loop = () => {
    // The mixer's published timeline frame (abi.h Status), 64-bit
    const playhead = Number(Atomics.load(new BigInt64Array(memory.buffer, statusAddress, 1), 0));
    fill(playhead);
    if (performance.now() - reported >= 1000) {
      self.postMessage({ busyMs: busy, passes });
      busy = 0;
      passes = 0;
      reported = performance.now();
    }
    setTimeout(loop, 10);
  };
  loop();
};
