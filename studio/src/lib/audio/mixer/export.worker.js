// @ts-check
/**
 * The mixer's export (ADR 016, section 7), in a worker with its own memory: the module renders a
 * range of a mix offline, reading the conformed files through the same rings as playback. Here
 * the rings are filled before the blocks that need them, so nothing ever starves: the output is
 * what playback would give, bit for bit, as fast as the files are read and the mix computed.
 * The mix is handed on in pieces, each when it is asked for: it is never whole in memory.
 *
 * From the page: { type: 'start', bytes, sampleRate, records, lanes, chains, sources, rings,
 * first, length, tap }, answered by { type: 'ready', method }; then { type: 'next' }, answered by
 * { type: 'piece', left, right, done } (the arrays transferred; the last, done, also with the
 * meters' readings, { master, voice }, over the range), or once { type: 'measure' },
 * answered by { type: 'measured', master, voice }: the loudness meters' readings over the range,
 * to its last frame (ADR 024; `tap`: the voice whose meter runs, -1 for none). Any failure:
 * { type: 'failed', message }.
 */
import {
  BLOCK,
  METER,
  MAX_MEMORY,
  MixerLink,
  OfflineMixer,
  RECORD,
  TRANSPORT,
  busChainRecord,
  lanesRecord,
  paramsRecord,
  poolRecord,
  record,
  sourceInfoRecord
} from './module.js';
import { createRingFiller } from './rings.js';
import { chooseMethod, closeConformed, openConformed, readFrames } from './files.js';

/**
 * @typedef {{ onmessage: ((event: MessageEvent) => void) | null,
 *   postMessage: (message: unknown, transfer?: Transferable[]) => void }} WorkerScope
 * @typedef {{ index: number, uuid: string, id: string, channels: number, frames: number }} ExportSource
 * @typedef {Required<Pick<import('./MixerEngine').RingOptions,
 *   'samples' | 'priming' | 'horizon' | 'margin' | 'chunk'>> & { count: number }} ExportRings
 */
const scope = /** @type {WorkerScope} */ (/** @type {unknown} */ (globalThis));

/** Frames handed on at a time: a second at 48 kHz, whole blocks */
const PIECE = BLOCK * 375;
/** The rings are filled every this many blocks: far less than what a ring keeps ahead */
const FILL_EVERY = 8;
/** Rings added at a time when the mixer wants more */
const MORE_RINGS = 16;
/** The edge rule's fade, s (ADR 016, section 5) */
const EDGE_FADE = 0.004;

/**
 * @typedef {Object} Export
 * @property {OfflineMixer} mixer
 * @property {MixerLink} link
 * @property {ReturnType<typeof createRingFiller>} filler
 * @property {Map<number, import('./files.js').OpenFile>} files
 * @property {number} samples - of a ring
 * @property {number} block - the next block's context index
 * @property {number} rendered - frames handed on
 * @property {number} length - frames to hand on
 * @property {number} fade - frames the edge rule fades at the end
 */

/** @type {Export | null} */
let job = null;

/** Every read the rings ask for, until none is left */
async function fill() {
  const { filler, files } = /** @type {Export} */ (job);
  for (let jobs = filler.jobs(); jobs.length; jobs = filler.jobs()) {
    for (const read of jobs) {
      const file = files.get(read.source);
      if (!file) throw new Error(`The export has no file for source ${read.source}`);
      filler.complete(read, await readFrames(file, read.frame, read.count));
    }
  }
}

/** More rings, as many as the mixer wanted and at least MORE_RINGS */
function addRings(/** @type {number} */ wanted) {
  const { mixer, samples } = /** @type {Export} */ (job);
  const count = Math.max(wanted, MORE_RINGS);
  const address = mixer.heap.alloc(count * samples * 4);
  if (address === null) throw new Error('The export has no memory left for its rings');
  mixer.apply([poolRecord(address, count, samples)]);
}

/** One block of the module, the rings filled first when it is their turn */
async function step() {
  const current = /** @type {Export} */ (job);
  if (current.block % FILL_EVERY === 0) {
    await fill();
    const { ringsWanted } = current.link.status();
    if (ringsWanted > 0) addRings(ringsWanted);
  }
  return current.mixer.instance.process(current.block++ * BLOCK);
}

/**
 * @param {{ bytes: ArrayBuffer | WebAssembly.Module, sampleRate: number,
 *   records: import('./module.js').MixerRecord[], sources: ExportSource[], rings: ExportRings,
 *   lanes?: Array<{ slot: number, data: Float64Array, count: number }>,
 *   chains?: Array<{ slot: number, data: Float64Array }>,
 *   edge: number, first: number, length: number, tap?: number }} options
 */
async function start({
  bytes,
  sampleRate,
  records,
  lanes = [],
  chains = [],
  sources,
  rings,
  edge,
  first,
  length,
  tap = -1
}) {
  const ringBytes = rings.count * rings.samples * 4;
  const mixer = new OfflineMixer(bytes, {
    sampleRate,
    maxBytes: Math.min(MAX_MEMORY, Math.ceil(ringBytes * 1.5) + (64 << 20))
  });
  const pool = mixer.heap.alloc(ringBytes);
  if (pool === null) throw new Error('The export has no memory for its rings');

  const method = await chooseMethod();
  const files = new Map(
    await Promise.all(
      sources.map(
        async source =>
          /** @type {[number, import('./files.js').OpenFile]} */ ([
            source.index,
            await openConformed(source, method)
          ])
      )
    )
  );
  job = {
    mixer,
    link: new MixerLink(mixer.memory, mixer.instance.layout),
    // Every sliding ring is topped up whenever it is half empty
    filler: createRingFiller(mixer.memory, mixer.instance.layout.rings, {
      lowWater: Infinity,
      chunk: rings.chunk
    }),
    files,
    samples: rings.samples,
    block: 0,
    rendered: 0,
    length,
    fade: Math.round(EDGE_FADE * sampleRate)
  };
  mixer.apply([
    record(RECORD.EDGE, -1, [edge]),
    paramsRecord(rings),
    poolRecord(pool, rings.count, rings.samples),
    ...sources.map(({ index, channels, frames }) => sourceInfoRecord(index, channels, frames)),
    ...records,
    // Each voice's automation, in this memory (ADR 027)
    ...lanes.map(({ slot, data, count }) => {
      const address = mixer.heap.alloc(data.byteLength);
      if (address === null) throw new Error('The export has no memory for its automation');
      new Float64Array(mixer.memory.buffer, address, data.length).set(data);
      return lanesRecord(slot, { address, count });
    }),
    // Each bus's effects (ADR 028): read when applied
    ...chains.map(({ slot, data }) => {
      const address = mixer.heap.alloc(data.byteLength);
      if (address === null) throw new Error("The export has no memory for its buses' effects");
      new Float64Array(mixer.memory.buffer, address, data.length).set(data);
      return busChainRecord(slot, { address, doubles: data.length });
    }),
    ...(tap >= 0 ? [record(RECORD.TAP, tap)] : []),
    record(RECORD.PAUSE, -1, [], first)
  ]);

  // Stopped where the range starts, the mixer asks for the rings of what plays there; once they
  // are all filled, the play starts with its first block
  for (;;) {
    mixer.instance.process(job.block++ * BLOCK);
    await fill();
    const { ringsWanted } = job.link.status();
    if (!ringsWanted) break;
    addRings(ringsWanted);
  }
  // Master's limiter delays what plays by whole blocks (ADR 028): those blocks come before the
  // range and are left out, and Master's meter starts after them. A clip's meter is not delayed.
  const { latency } = job.link.status();
  const delayed = tap < 0 ? latency : 0;
  // The play starts with the next block: the meters stop where the range ends, inside its block
  mixer.apply([
    record(RECORD.PLAY, -1, [0], first),
    record(RECORD.METER_END, -1, [job.block * BLOCK + delayed + length])
  ]);
  if (delayed) {
    for (let skipped = 0; skipped < delayed; skipped += BLOCK) await step();
    mixer.apply([record(RECORD.METER, METER.MASTER)]);
  }
  return method;
}

/**
 * The next piece of the mix, the last with the edge rule's fade (a tail still ringing there
 * fades out; silence stays silence) and, measured to the range's last frame, the meters'
 * readings
 */
async function next() {
  const current = /** @type {Export} */ (job);
  const left = current.length - current.rendered;
  // A piece is never shorter than the fade at the end: the last one takes what would be left
  const count = left - PIECE < current.fade ? left : Math.min(PIECE, left);
  const channels = [new Float32Array(count), new Float32Array(count)];
  for (let at = 0; at < count; at += BLOCK) {
    const [l, r] = await step();
    const frames = Math.min(BLOCK, count - at);
    channels[0].set(l.subarray(0, frames), at);
    channels[1].set(r.subarray(0, frames), at);
  }
  current.rendered += count;

  played();
  const done = current.rendered >= current.length;
  if (!done) return { channels, done, meters: null };
  fadeEnd(channels, Math.min(count, current.fade));
  return { channels, done, meters: current.link.meters() };
}

/** The meters' readings after every block of the range (they stop at its last frame) */
async function measure() {
  const current = /** @type {Export} */ (job);
  for (; current.rendered < current.length; current.rendered += BLOCK) await step();
  played();
  return current.link.meters();
}

/** The status, once the mix played as it should: from its start, never starved */
function played() {
  const status = /** @type {Export} */ (job).link.status();
  if (status.transport !== TRANSPORT.PLAYING) throw new Error('The export did not play');
  if (status.underruns) throw new Error(`The export starved for ${status.underruns} frames`);
  return status;
}

/**
 * The last frames, while something still rings: faded out by the edge rule's curve
 * @param {Float32Array[]} channels
 * @param {number} frames
 */
function fadeEnd(channels, frames) {
  const { mx_fade_gain } = /** @type {Export} */ (job).mixer.instance.exports;
  const end = channels[0].length;
  for (let i = 0; i < frames; i++) {
    const gain = mx_fade_gain(1, 1 - (i + 1) / frames);
    for (const channel of channels) channel[end - frames + i] *= gain;
  }
}

function finish() {
  job?.files.forEach(file => closeConformed(file));
  job = null;
}

scope.onmessage = async ({ data }) => {
  try {
    if (data.type === 'start') {
      scope.postMessage({ type: 'ready', method: await start(data) });
    } else if (data.type === 'measure') {
      const meters = await measure();
      finish();
      scope.postMessage({ type: 'measured', ...meters });
    } else if (data.type === 'next') {
      const { channels, done, meters } = await next();
      if (done) finish();
      scope.postMessage({ type: 'piece', left: channels[0], right: channels[1], done, ...meters }, [
        channels[0].buffer,
        channels[1].buffer
      ]);
    }
  } catch (error) {
    finish();
    scope.postMessage({
      type: 'failed',
      message: error instanceof Error ? error.message : String(error)
    });
  }
};
