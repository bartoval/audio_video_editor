/**
 * A reader on its own thread for the rig (rig.js, `external`): the production filler of
 * src/lib/audio/mixer/rings.js on the mixer's shared memory, while the mixer runs on the main
 * thread. It poisons a ring (NaN) before its first write for a request, and what a sliding ring's
 * mixer has consumed; it sleeps at random, so that its writes fall anywhere among the mixer's
 * blocks. It reports any request whose generation went back.
 */
import { parentPort, workerData } from 'node:worker_threads';
import {
  createRingFiller,
  readRequest,
  readWritten,
  ringCount,
  wakeView
} from '../../src/lib/audio/mixer/rings.js';

const { buffer, rings, ringSamples, lowWater, chunk } = workerData;
const memory = { buffer };
let filler = createRingFiller(memory, rings, { lowWater, chunk });
/** @type {Array<{ channels: number, data: Float32Array }>} */
let sources = [];
const generations = [];
const poisoned = [];
const poisonedTo = [];
const stats = { reads: 0, dropped: 0, errors: [] };
let running = true;
let slowness = 0;
let seed = 12345;
const random = () => {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed / 2 ** 32;
};
const sleeping = new Int32Array(new SharedArrayBuffer(4));
const sleep = ms => Atomics.wait(sleeping, 0, 0, ms);

parentPort.on('message', message => {
  if (message.type === 'source') {
    sources[message.index] = { channels: message.channels, data: new Float32Array(message.data) };
  } else if (message.type === 'reset') {
    filler = createRingFiller(memory, rings, { lowWater, chunk });
    sources = [];
    slowness = message.slowness;
  } else if (message.type === 'sync') {
    parentPort.postMessage({ type: 'synced', id: message.id });
  } else if (message.type === 'stop') {
    running = false;
  }
});

/** NaN in the rings no request holds, and in what a sliding ring's mixer has consumed */
function poison() {
  const count = ringCount(memory, rings);
  for (let ring = 0; ring < count; ring++) {
    const request = readRequest(memory, rings, ring);
    if (!request) continue;
    if (request.generation < (generations[ring] ?? 0)) {
      stats.errors.push(
        `Ring ${ring}: generation ${request.generation} after ${generations[ring]}`
      );
    }
    generations[ring] = request.generation;
    if (request.source < 0) {
      if (poisoned[ring] !== request.generation) {
        poisoned[ring] = request.generation;
        new Float32Array(buffer, request.data, ringSamples).fill(NaN);
      }
      continue;
    }
    if (poisoned[ring] !== request.generation) continue;
    if (request.end - request.first <= request.frames) continue;
    const written = readWritten(memory, rings, ring);
    if (written.generation !== (request.generation & 0xffffff)) continue;
    const data = new Float32Array(buffer, request.data, request.frames * request.channels);
    const from = Math.max(poisonedTo[ring] ?? 0, written.frames - request.frames, 0);
    const to = Math.min(request.consumed, written.frames);
    for (let frame = from; frame < to; frame++) {
      const slot = (frame % request.frames) * request.channels;
      data.fill(NaN, slot, slot + request.channels);
    }
    poisonedTo[ring] = Math.max(poisonedTo[ring] ?? 0, to);
  }
}

const wake = wakeView(memory, rings);
while (running) {
  const seen = Atomics.load(wake, 0);
  poison();
  const jobs = filler.jobs();
  for (const job of jobs) {
    if (slowness && random() < 0.3) sleep(random() * slowness);
    const source = sources[job.source];
    if (!source) {
      filler.fail(job);
      continue;
    }
    // The ring's first write for this request: everything in it is poison before
    const request = readRequest(memory, rings, job.ring);
    if (request && request.generation === job.generation && poisoned[job.ring] !== job.generation) {
      poisoned[job.ring] = job.generation;
      poisonedTo[job.ring] = 0;
      new Float32Array(buffer, request.data, ringSamples).fill(NaN);
    }
    const samples = source.data.slice(
      job.frame * source.channels,
      (job.frame + job.count) * source.channels
    );
    stats.reads++;
    if (!filler.complete(job, samples)) stats.dropped++;
  }
  // Messages get in between two passes; with nothing to read, it waits for a request
  if (jobs.length) await new Promise(resolve => setImmediate(resolve));
  else await Atomics.waitAsync(wake, 0, seen, 1).value;
}
parentPort.postMessage({ type: 'stopped', stats });
