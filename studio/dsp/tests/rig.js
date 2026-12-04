/**
 * A test rig for the rings (ADR 016, section 3): the module twice on the same plan. One instance
 * reads its sources through rings, filled by a simulated reader (the production filler of
 * src/lib/audio/mixer/rings.js, its reads answered after a latency in blocks); the other, the
 * reference, has every source whole in its memory.
 *
 * - Poison: ring memory holds NaN wherever the mixer may not read it: all of a ring when its
 *   request changes, and what a sliding ring's mixer has consumed. No output may contain it.
 * - The reference follows the ring instance's transport: it plays from the block the ring
 *   instance starts at (which waits for its rings), so both render the same blocks. Where
 *   nothing was starved since a pass (or an audition) began, their outputs are the same bits.
 * - Each ring's generation only grows, and every ring is free or held, never lost.
 */
import {
  AUDITION,
  BLOCK,
  MixerLink,
  OfflineMixer,
  RECORD,
  loopRecord,
  paramsRecord,
  poolRecord,
  record,
  ringSourceRecord,
  sourceInfoRecord,
  sourceRecord,
  voiceRecords
} from '../../src/lib/audio/mixer/module.js';
import {
  createRingFiller,
  readRequest,
  readWritten,
  ringCount
} from '../../src/lib/audio/mixer/rings.js';

export const RATE = 48000;

/**
 * @param {Buffer | WebAssembly.Module} bytes - mixer.wasm
 * @param {object} [options] - frames, small so that windows slide and wrap within a few blocks;
 *   latency: blocks a read takes; external: a reader on another thread fills and poisons the
 *   rings (reader.thread.js), told of the sources and of a reset through these callbacks; pace:
 *   ms each block takes, so that such a reader can keep up
 */
export function createRig(
  bytes,
  {
    ringSamples = 4096,
    rings = 24,
    priming = 512,
    horizon = 1536,
    margin = 256,
    lowWater = 1024,
    chunk = 512,
    latency = () => 0,
    external = null,
    pace = 0
  } = {}
) {
  const mixer = new OfflineMixer(bytes, { sampleRate: RATE, maxBytes: 64 << 20 });
  const sleeping = new Int32Array(new SharedArrayBuffer(4));
  const reference = new OfflineMixer(bytes, { sampleRate: RATE, maxBytes: 256 << 20 });
  const { memory } = mixer;
  const at = mixer.instance.layout.rings;
  const link = new MixerLink(memory, mixer.instance.layout);
  const referenceLink = new MixerLink(reference.memory, reference.instance.layout);
  let filler = createRingFiller(memory, at, { lowWater, chunk });
  /** @type {Array<{ channels: number, frames: number, data: Float32Array, address: number }>} */
  let sources = [];
  /** @type {Array<{ job: import('../../src/lib/audio/mixer/rings.js').RingJob, due: number }>} */
  let reads = [];
  /** @type {number[]} */
  const generations = [];
  /** @type {number[]} */
  const poisonedTo = [];
  let block = 0;
  let context = 0;
  /** @type {{ from: number } | null} a play the reference waits to start */
  let playing = null;
  /** @type {{ slot: number, frame: number, changed?: boolean } | null} */
  let auditioning = null;
  let passClean = true;
  let auditionClean = true;
  let auditionHeard = false;
  let last = link.status();
  const stats = { blocks: 0, compared: 0, starved: 0, requests: 0, reads: 0, dropped: 0 };

  const addRings = (/** @type {number} */ count) => {
    const address = mixer.heap.alloc(count * ringSamples * 4);
    new Float32Array(memory.buffer, address, count * ringSamples).fill(NaN);
    mixer.apply([poolRecord(address, count, ringSamples)]);
  };
  const setUp = () => {
    mixer.apply([paramsRecord({ priming, horizon, margin })]);
    if (rings) addRings(rings);
  };
  setUp();

  /** NaN where the mixer may not read: a ring asked for anew, and what a sliding one consumed */
  const poison = () => {
    const count = ringCount(memory, at);
    for (let ring = 0; ring < count; ring++) {
      const request = readRequest(memory, at, ring);
      if (!request) throw new Error('A request left half written');
      if (request.generation < (generations[ring] ?? 0)) {
        throw new Error(
          `Ring ${ring}: generation ${request.generation} after ${generations[ring]}`
        );
      }
      if (request.generation !== generations[ring]) {
        generations[ring] = request.generation;
        poisonedTo[ring] = 0;
        stats.requests++;
        new Float32Array(memory.buffer, request.data, ringSamples).fill(NaN);
        continue;
      }
      if (request.source < 0 || request.end - request.first <= request.frames) continue;
      const written = readWritten(memory, at, ring);
      if (written.generation !== (request.generation & 0xffffff)) continue;
      const data = new Float32Array(memory.buffer, request.data, request.frames * request.channels);
      const from = Math.max(poisonedTo[ring], written.frames - request.frames, 0);
      const to = Math.min(request.consumed, written.frames);
      for (let frame = from; frame < to; frame++) {
        const slot = (frame % request.frames) * request.channels;
        data.fill(NaN, slot, slot + request.channels);
      }
      poisonedTo[ring] = Math.max(poisonedTo[ring], to);
    }
  };

  const reader = {
    /** Stalled: it starts no read and finishes none */
    paused: false,
    step() {
      if (reader.paused) return;
      // What was read is written, then the next reads start, as a reader that loops while it has work
      for (let i = 0; i < reads.length;) {
        const { job, due } = reads[i];
        if (due > block) {
          i++;
          continue;
        }
        reads.splice(i, 1);
        const source = sources[job.source];
        const samples = source.data.slice(
          job.frame * source.channels,
          (job.frame + job.count) * source.channels
        );
        stats.reads++;
        if (!filler.complete(job, samples)) stats.dropped++;
      }
      for (const job of filler.jobs()) reads.push({ job, due: block + latency() });
    }
  };

  /**
   * A record for both instances. One for a voice whose audition has not started yet: the
   * reference copies the voice when the audition starts, the ring instance when it is asked
   * for, so that audition is not compared.
   */
  const both = (/** @type {any[]} */ records) => {
    if (auditioning && records.some(item => item.index === auditioning?.slot)) {
      auditioning.changed = true;
    }
    mixer.apply(records);
    reference.apply(records);
  };

  const rig = {
    mixer,
    reference,
    link,
    reader,
    stats,
    addRings,

    /**
     * Both mixers as new, on the same memory: the rings' generations go on from where they were
     * @param {() => number} [nextLatency]
     */
    reset(nextLatency = latency) {
      mixer.reset();
      reference.reset();
      latency = nextLatency;
      filler = createRingFiller(memory, at, { lowWater, chunk });
      sources = [];
      reads = [];
      reader.paused = false;
      playing = null;
      auditioning = null;
      passClean = auditionClean = true;
      auditionHeard = false;
      external?.reset();
      setUp();
      last = link.status();
    },

    /** The reader has what it was told: at once for the simulated one */
    ready: () => external?.ready() ?? Promise.resolve(),
    layout: { rings: at, ringSamples, lowWater, chunk },

    /**
     * A source of interleaved frames: read through rings by one instance, whole in the memory
     * of the other
     * @param {number} channels
     * @param {number} frames
     * @param {(channel: number, frame: number) => number} sample
     */
    addSource(channels, frames, sample) {
      const data = new Float32Array(frames * channels);
      for (let i = 0; i < frames; i++)
        for (let c = 0; c < channels; c++) data[i * channels + c] = sample(c, i);
      const address = reference.heap.alloc(data.byteLength);
      new Float32Array(reference.memory.buffer, address, data.length).set(data);
      sources.push({ channels, frames, data, address });
      external?.source(sources.length - 1, channels, data);
      mixer.apply([sourceInfoRecord(sources.length - 1, channels, frames)]);
      return sources.length - 1;
    },

    /**
     * A voice: where it plays (frames) and what of its source
     * @param {number} slot
     * @param {{ source: number | null, start: number, offset?: number, length: number, gain?: number,
     *   pan?: number, muted?: boolean, order?: number, fades?: object, eq?: object | null }} voice
     */
    voice(
      slot,
      {
        source,
        start,
        offset = 0,
        length,
        gain = 1,
        pan = 0,
        muted = false,
        order = slot,
        fades,
        eq = null
      }
    ) {
      const placed = voiceRecords(slot, {
        start: start / RATE,
        offset,
        length,
        duration: length / RATE,
        muted,
        order,
        gain,
        pan,
        fades: fades ?? { in: 0, out: 0, inCurve: 'linear', outCurve: 'linear' },
        eq,
        solo: null
      });
      const held = source === null ? null : sources[source];
      if (auditioning?.slot === slot) auditioning.changed = true;
      mixer.apply([...placed, ringSourceRecord(slot, source)]);
      reference.apply([
        ...placed,
        held
          ? sourceRecord(slot, held.address, held.channels, held.frames, true)
          : sourceRecord(slot, 0, 2, 0, false)
      ]);
    },

    remove(/** @type {number} */ slot) {
      both([record(RECORD.VOICE_REMOVE, slot)]);
    },

    send: both,

    /** Play from a frame: the reference stops where the ring instance does, and starts with it */
    play(/** @type {number} */ from, wait = RATE * 2) {
      mixer.apply([record(RECORD.PLAY, -1, [wait], from)]);
      reference.apply([record(RECORD.PAUSE, -1, [], from)]);
      playing = { from };
    },

    pause(/** @type {number} */ frame) {
      both([record(RECORD.PAUSE, -1, [], frame)]);
      playing = null;
    },

    loop(/** @type {{ start: number, end: number } | null} */ range) {
      both([loopRecord(range)]);
    },

    audition(/** @type {number} */ slot, frame = 0, wait = RATE * 2) {
      mixer.apply([record(RECORD.AUDITION_PLAY, slot, [wait], frame)]);
      reference.apply([record(RECORD.AUDITION_STOP)]);
      auditioning = { slot, frame };
    },

    stopAudition() {
      both([record(RECORD.AUDITION_STOP)]);
      auditioning = null;
    },

    /**
     * One block of both: the outputs, and whether they must be the same bits (nothing starved
     * in the pass and the audition heard in it)
     */
    block() {
      if (external) {
        if (pace) Atomics.wait(sleeping, 0, 0, pace);
      } else {
        // Poison first: a ring asked for anew is NaN before the reader writes to it
        poison();
        reader.step();
      }
      const [l, r] = mixer.instance.process(context);
      const left = Float32Array.from(l);
      const right = Float32Array.from(r);
      const status = link.status();
      const [info] = link.masterBlocks(link.masterWritten() - BLOCK, link.masterWritten());

      for (let i = 0; i < BLOCK; i++) {
        if (Number.isNaN(left[i]) || Number.isNaN(right[i])) {
          throw new Error(`Poison in the output: block ${block}, frame ${i}`);
        }
      }

      // The reference starts its play, and its audition, in the block the ring instance did
      if (status.starts !== last.starts) {
        if (playing) reference.apply([record(RECORD.PLAY, -1, [0], playing.from)]);
        playing = null;
        passClean = true;
      }
      const auditionStarted =
        auditioning &&
        (status.audition === AUDITION.AUDITIONING || status.audition === AUDITION.ENDED);
      if (auditionStarted && auditioning) {
        reference.apply([record(RECORD.AUDITION_PLAY, auditioning.slot, [0], auditioning.frame)]);
        auditionClean = !auditioning.changed;
        auditioning = null;
      }
      if (status.underruns !== last.underruns) {
        passClean = false;
        auditionClean = false;
        stats.starved++;
      }
      const [refL, refR] = reference.instance.process(context);
      const referenceLeft = Float32Array.from(refL);
      const referenceRight = Float32Array.from(refR);

      // Heard in this block: the timeline while it moved, the audition while it played in either
      // (a starved one may ring out a block apart from the reference's)
      const auditionNow =
        status.audition === AUDITION.AUDITIONING ||
        referenceLink.status().audition === AUDITION.AUDITIONING;
      const heard = auditionStarted || auditionNow || auditionHeard;
      const clean = (info.timeline === null || passClean) && (!heard || auditionClean);
      auditionHeard = auditionNow;

      last = status;
      block++;
      context += BLOCK;
      stats.blocks++;
      return { left, right, referenceLeft, referenceRight, clean, status, info };
    },

    /**
     * Blocks, each checked against the reference where it must equal it
     * @param {number} count
     * @returns {{ left: number[], right: number[], blocks: ReturnType<typeof rig.block>[] }}
     */
    run(count) {
      const left = [];
      const right = [];
      const blocks = [];
      for (let n = 0; n < count; n++) {
        const result = rig.block();
        if (result.clean) {
          stats.compared++;
          for (let i = 0; i < BLOCK; i++) {
            if (
              !Object.is(result.left[i], result.referenceLeft[i]) ||
              !Object.is(result.right[i], result.referenceRight[i])
            ) {
              const other = referenceLink.status();
              const brief = ({ transport, audition, sounding, timelineFrame, auditionFrame }) =>
                JSON.stringify({ transport, audition, sounding, timelineFrame, auditionFrame });
              throw new Error(
                `Block ${block - 1}, frame ${i}: ${result.left[i]}/${result.right[i]} through rings, ` +
                  `${result.referenceLeft[i]}/${result.referenceRight[i]} from memory; ` +
                  `rings ${brief(result.status)}, memory ${brief(other)}`
              );
            }
          }
        }
        left.push(...result.left);
        right.push(...result.right);
        blocks.push(result);
      }
      return { left, right, blocks };
    },

    /** The requests as they stand: [{ generation, source, first, end, ... }] */
    requests() {
      return Array.from({ length: ringCount(memory, at) }, (_, ring) =>
        readRequest(memory, at, ring)
      );
    }
  };

  return rig;
}
