/**
 * The rings with a real reader thread (ADR 016, stage 3): node:worker_threads on the mixer's
 * shared memory, filling rings while the mixer runs on this thread, under the random sequences of
 * sequences.js. The same invariants as with the simulated reader: no poison in the output, the
 * reference's bits wherever nothing was starved, generations that only grow, every ring free
 * after each sequence. What ran is written to dsp/build/rings-threads.json.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { createRig } from './rig.js';
import { runSequence } from './sequences.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const module = new WebAssembly.Module(
  readFileSync(path.join(here, '..', '..', 'src', 'lib', 'audio', 'mixer', 'mixer.wasm'))
);
const SEQUENCES = Number(process.env.RINGS_THREAD_SEQUENCES ?? 60);

describe('rings with a reader on another thread', () => {
  it(`keeps its invariants over ${SEQUENCES} sequences`, { timeout: 600000 }, async () => {
    /** @type {Worker | null} */
    let worker = null;
    let sync = 0;
    /** @type {Map<number, () => void>} */
    const waiting = new Map();
    const rig = createRig(module, {
      pace: 0.3,
      external: {
        source: (index, channels, data) => {
          const shared = new SharedArrayBuffer(data.byteLength);
          new Float32Array(shared).set(data);
          worker?.postMessage({ type: 'source', index, channels, data: shared });
        },
        reset: () => worker?.postMessage({ type: 'reset', slowness: Math.random() < 0.3 ? 3 : 0 }),
        ready: () =>
          new Promise(resolve => {
            waiting.set(++sync, resolve);
            worker?.postMessage({ type: 'sync', id: sync });
          })
      }
    });
    worker = new Worker(path.join(here, 'reader.thread.js'), {
      workerData: { buffer: rig.mixer.memory.buffer, ...rig.layout }
    });
    const stopped = new Promise((resolve, reject) => {
      worker.on('error', reject);
      worker.on('message', message => {
        if (message.type === 'synced') waiting.get(message.id)?.();
        else if (message.type === 'stopped') resolve(message.stats);
      });
    });

    for (let seed = 1; seed <= SEQUENCES; seed++) {
      const log = [];
      try {
        await runSequence(rig, seed, log);
      } catch (error) {
        worker.terminate();
        throw new Error(`Seed ${seed}, after ${log.join(', ')}: ${error.message}`, {
          cause: error
        });
      }
    }
    worker.postMessage({ type: 'stop' });
    const reader = await stopped;

    mkdirSync(path.join(here, '..', 'build'), { recursive: true });
    writeFileSync(
      path.join(here, '..', 'build', 'rings-threads.json'),
      JSON.stringify({ sequences: SEQUENCES, ...rig.stats, reader }, null, 2)
    );
    expect(reader.errors).toEqual([]);
    expect(reader.reads).toBeGreaterThan(SEQUENCES * 10);
    // The reader kept up for most of it, so most blocks were compared; some were starved
    expect(rig.stats.compared / rig.stats.blocks).toBeGreaterThan(0.5);
    expect(rig.stats.starved).toBeGreaterThan(0);
  });
});
