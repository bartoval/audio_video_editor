// @ts-check

/**
 * The WASM mixer from JavaScript (ADR 016): the records it reads, its memory, its instance, and
 * the main thread's side of a running mixer (the command queue, the status, the taps). The
 * layout mirrors dsp/src/abi.h; ABI_VERSION must equal the module's.
 */

export const ABI_VERSION = 10;
export const BLOCK = 128;

export const RECORD = Object.freeze({
  COMMIT: 1,
  PLAN: 2,
  EDGE: 3,
  SOURCE: 4,
  POOL: 5,
  PARAMS: 6,
  VOICE_SOURCE: 10,
  VOICE_PLACE: 11,
  VOICE_MIX: 12,
  VOICE_FADES: 13,
  VOICE_EQ: 14,
  VOICE_BAND: 15,
  VOICE_LISTEN: 16,
  VOICE_REMOVE: 17,
  TAP: 18,
  PLAY: 20,
  PAUSE: 21,
  AUDITION_PLAY: 22,
  AUDITION_STOP: 23,
  LOOP: 24,
  METER: 25,
  METER_END: 26,
  VOICE_GATE: 27,
  VOICE_COMPRESSOR: 28,
  VOICE_MAKEUP: 29,
  VOICE_DEESSER: 30,
  VOICE_LEVEL: 31,
  VOICE_LANES: 32,
  BUS_PLACE: 33,
  BUS_MIX: 34,
  BUS_CHAIN: 35,
  BUS_SEND: 36,
  BUS_REMOVE: 37,
  VOICE_ROUTE: 38,
  VOICE_SEND: 39
});

/** A bus's effects as the mixer knows them (abi.h, InsertType) */
export const INSERT = Object.freeze({ eq: 1, gate: 2, compressor: 3, deesser: 4, limiter: 5 });

/** Buses the mixer holds, Master (0) included; effects on each; sends of a voice or a bus */
export const MAX_BUSES = 64;
export const MAX_BUS_INSERTS = 8;
export const MAX_SENDS = 8;

/** The voice's dynamics records (abi.h): sent when their slot changes */
export const DYNAMICS_RECORDS = Object.freeze({
  gate: [RECORD.VOICE_GATE],
  compressor: [RECORD.VOICE_COMPRESSOR, RECORD.VOICE_MAKEUP],
  deesser: [RECORD.VOICE_DEESSER]
});

/** Blocks the reductions' ring keeps (abi.h, Reductions), and its values in each */
const REDUCTION_BLOCKS = 256;
const REDUCTION_VALUES = 4;

/** The loudness meters (abi.h, Meters): the master's, then the tapped voice's */
export const METER = Object.freeze({ MASTER: 0, VOICE: 1, BOTH: -1 });
const METER_READING_BYTES = 88;

export const TRANSPORT = Object.freeze({ STOPPED: 0, WAITING: 1, PLAYING: 2, STOPPING: 3 });
export const AUDITION = Object.freeze({ IDLE: 0, AUDITIONING: 1, ENDED: 2, PRIMING: 3 });

const RECORD_BYTES = 64;
const QUEUE_RECORDS = 4096;
const QUEUE_HEADER = 64;
export const VOICE_TAP_FRAMES = 1 << 13;
export const MASTER_TAP_FRAMES = 1 << 15;
const MASTER_TAP_BLOCKS = MASTER_TAP_FRAMES / BLOCK;
/** A block's entry in the master tap: context, timeline, after (int64), split, play (int32) */
const BLOCK_INFO_BYTES = 32;
/** The rings (abi.h): a 64-byte head (count, samples, wake), then a 64-byte header per ring */
export const RINGS_HEAD = 64;
export const RING_HEADER = 64;
/** Samples of a ring: 1 MiB; its frames are that over the source's channels, a power of two */
export const RING_SAMPLES = 1 << 18;
/** The module's own data and stack fit in its first 16 MiB (the linker's initial memory) */
const INITIAL_PAGES = 256;
const PAGE = 65536;
/** A wasm32 module addresses 4 GiB at most (the build links it with that maximum) */
export const MAX_MEMORY = 65536 * PAGE;

const CURVES = { linear: 0, log: 1, s: 2 };
const BAND_TYPES = { highpass: 0, lowshelf: 1, peaking: 2, notch: 3, highshelf: 4, lowpass: 5 };

/**
 * @typedef {{ type: number, index?: number, frame?: number, v?: number[] }} MixerRecord
 * @typedef {{ queue: number, status: number, taps: number, rings: number, meters: number, reductions: number, levels: number, heap: number }} MixerLayout
 *
 * A loudness meter's readings as the module publishes them (abi.h, MeterReading): energies (mean
 * squares of the K-weighted channels; 0: nothing measured) and linear peaks
 * @typedef {Object} MeterReading
 * @property {number} frames - measured since it last started
 * @property {number} momentary
 * @property {number} shortTerm
 * @property {number} integrated
 * @property {number} momentaryMax
 * @property {number} shortTermMax
 * @property {number} rangeLow - the loudness range's 10th percentile of short-term loudness
 * @property {number} rangeHigh - its 95th
 * @property {number} truePeak
 * @property {number} samplePeak
 */

/** The mixer was built for another ABI than this JavaScript: a stale cached file */
export class StaleModuleError extends Error {}

/**
 * Shared memory for one mixer, up to `maxBytes` (at most MAX_MEMORY)
 * @param {number} maxBytes
 */
export const createMemory = maxBytes =>
  new WebAssembly.Memory({
    initial: INITIAL_PAGES,
    maximum: Math.max(INITIAL_PAGES, Math.ceil(Math.min(maxBytes, MAX_MEMORY) / PAGE)),
    shared: true
  });

/**
 * The module's instance on a memory: only one may run code on it (each has its stack at the same
 * address)
 * @param {BufferSource | WebAssembly.Module} bytes
 * @param {WebAssembly.Memory} memory
 */
export function createInstance(bytes, memory) {
  const module = bytes instanceof WebAssembly.Module ? bytes : new WebAssembly.Module(bytes);
  const exports = /** @type {any} */ (
    new WebAssembly.Instance(module, { env: { memory } }).exports
  );
  if (exports.mx_abi() !== ABI_VERSION) {
    throw new StaleModuleError(`Mixer ABI ${exports.mx_abi()}, expected ${ABI_VERSION}`);
  }
  /** @type {MixerLayout} */
  const layout = {
    queue: exports.mx_queue() >>> 0,
    status: exports.mx_status() >>> 0,
    taps: exports.mx_taps() >>> 0,
    rings: exports.mx_rings() >>> 0,
    meters: exports.mx_meters() >>> 0,
    reductions: exports.mx_reductions() >>> 0,
    levels: exports.mx_levels() >>> 0,
    heap: exports.mx_heap_base() >>> 0
  };

  return {
    exports,
    memory,
    layout,
    /** @param {number} sampleRate */
    init(sampleRate) {
      exports.mx_init(sampleRate);
    },
    /**
     * One block: [left, right], views into the memory, valid until the next block
     * @param {number} contextFrame
     */
    process(contextFrame) {
      const pointer = exports.mx_process(contextFrame) >>> 0;
      return [
        new Float32Array(memory.buffer, pointer, BLOCK),
        new Float32Array(memory.buffer, pointer + BLOCK * 4, BLOCK)
      ];
    },
    /**
     * A group applied now, from the thread that runs the module
     * @param {Heap} heap
     * @param {MixerRecord[]} records
     */
    apply(heap, records) {
      if (!records.length) return;
      const address = heap.alloc(records.length * RECORD_BYTES);
      if (address === null) throw new Error('The mixer has no memory left for its plan');
      writeRecords(memory, address, records);
      exports.mx_apply(address, records.length);
      heap.free(address);
    }
  };
}

/** @typedef {ReturnType<typeof createInstance>} MixerInstance */

/**
 * @param {number} type
 * @param {number} [index]
 * @param {number[]} [v]
 * @param {number} [frame] - timeline frame to apply at, -1: the next block
 * @returns {MixerRecord}
 */
export const record = (type, index = -1, v = [], frame = -1) => ({ type, index, frame, v });

/**
 * Records as the module reads them, from `address`
 * @param {WebAssembly.Memory} memory
 * @param {number} address
 * @param {MixerRecord[]} records
 */
export function writeRecords(memory, address, records) {
  const view = new DataView(memory.buffer);
  records.forEach((item, i) => writeRecord(view, address + i * RECORD_BYTES, item));
}

/**
 * @param {DataView} view
 * @param {number} at
 * @param {MixerRecord} item
 */
function writeRecord(view, at, { type, index = -1, frame = -1, v = [] }) {
  view.setUint32(at, type, true);
  view.setInt32(at + 4, index, true);
  view.setBigInt64(at + 8, BigInt(Math.round(frame)), true);
  for (let i = 0; i < 6; i++) view.setFloat64(at + 16 + i * 8, v[i] ?? 0, true);
}

/**
 * JavaScript's part of the mixer's memory, above the module's own: first fit, 16-byte aligned,
 * growing the memory up to its maximum. Owned by one thread.
 */
export class Heap {
  /** @type {WebAssembly.Memory} */
  #memory;
  #base;
  #top;
  /** @type {Array<[number, number]>} free blocks: [address, bytes], by address */
  #free = [];
  /** @type {Map<number, number>} */
  #used = new Map();

  /**
   * @param {WebAssembly.Memory} memory
   * @param {number} base
   */
  constructor(memory, base) {
    this.#memory = memory;
    this.#base = align(base);
    this.#top = this.#base;
  }

  /**
   * @param {number} bytes
   * @returns {number | null} address, null when the memory cannot grow that far
   */
  alloc(bytes) {
    const size = align(Math.max(16, bytes));
    const index = this.#free.findIndex(([, length]) => length >= size);
    if (index >= 0) {
      const [address, length] = this.#free[index];
      if (length > size) this.#free[index] = [address + size, length - size];
      else this.#free.splice(index, 1);
      this.#used.set(address, size);
      return address;
    }
    const end = this.#top + size;
    const have = this.#memory.buffer.byteLength;
    if (end > have) {
      try {
        this.#memory.grow(Math.ceil((end - have) / PAGE));
      } catch {
        return null;
      }
    }
    const address = this.#top;
    this.#top = end;
    this.#used.set(address, size);
    return address;
  }

  /** @param {number} address */
  free(address) {
    const size = this.#used.get(address);
    if (size === undefined) return;
    this.#used.delete(address);
    this.#free.push([address, size]);
    this.#free.sort((a, b) => a[0] - b[0]);
    // Neighbours join, and the block at the top goes back to it
    this.#free = this.#free.reduce((joined, block) => {
      const last = joined.at(-1);
      if (last && last[0] + last[1] === block[0]) last[1] += block[1];
      else joined.push([...block]);
      return joined;
    }, /** @type {Array<[number, number]>} */ ([]));
    const last = this.#free.at(-1);
    if (last && last[0] + last[1] === this.#top) {
      this.#top = last[0];
      this.#free.pop();
    }
  }

  /** Everything freed at once */
  clear() {
    this.#free = [];
    this.#used.clear();
    this.#top = this.#base;
  }

  /** Bytes in use */
  get used() {
    let total = 0;
    this.#used.forEach(size => (total += size));
    return total;
  }
}

/** @param {number} value */
const align = value => (value + 15) & ~15;

/** A source's most channels: the mixer down-mixes them to stereo as Web Audio does */
export const MAX_CHANNELS = 8;

/**
 * The channels the mixer reads of an audio: all of them up to MAX_CHANNELS; past that the first
 * two, which is all Web Audio's down-mix keeps of a count it has no rule for
 * @param {{ numberOfChannels: number }} audio
 */
export const sourceChannels = ({ numberOfChannels }) =>
  numberOfChannels <= MAX_CHANNELS ? numberOfChannels : 2;

/**
 * Copy an AudioBuffer-like source into the heap, interleaved: the address, or null without memory
 * @param {Heap} heap
 * @param {WebAssembly.Memory} memory
 * @param {{ length: number, numberOfChannels: number, getChannelData: (c: number) => Float32Array }} audio
 */
export function copySource(heap, memory, audio) {
  const channels = sourceChannels(audio);
  const address = heap.alloc(audio.length * channels * 4);
  if (address === null) return null;
  const view = new Float32Array(memory.buffer, address, audio.length * channels);
  for (let c = 0; c < channels; c++) {
    const data = audio.getChannelData(c);
    for (let i = 0; i < audio.length; i++) view[i * channels + c] = data[i];
  }
  return address;
}

/**
 * A voice's records: where it plays, its gain and pan, its lanes, its fades, its EQ and the band
 * heard alone, its dynamics. A slot whose switch has a lane plays all the time (the lane turns it
 * on and off), so it is sent as on.
 * @param {number} slot
 * @param {object} voice
 * @param {number} voice.start - timeline seconds
 * @param {number} voice.offset - its first frame in its audio
 * @param {number} voice.length - frames it plays
 * @param {number} voice.duration - seconds, for its fades
 * @param {boolean} voice.muted
 * @param {number} voice.order - its place in the sum
 * @param {number} voice.gain
 * @param {number} voice.pan
 * @param {{ in: number, out: number, inCurve: string, outCurve: string }} voice.fades
 * @param {import('../../../project/eq').Eq | null} voice.eq
 * @param {import('../../../project/eq').EqBand | null} voice.solo
 * @param {import('../../../project/dynamics').Gate | null} [voice.gate]
 * @param {import('../../../project/dynamics').Compressor | null} [voice.compressor]
 * @param {import('../../../project/dynamics').Deesser | null} [voice.deesser]
 * @param {Record<string, unknown>} [voice.automation] - its lanes by parameter
 * @param {{ address: number, count: number } | null} [voice.lanes] - where the mixer reads them
 * @returns {MixerRecord[]}
 */
export function voiceRecords(
  slot,
  {
    start,
    offset,
    length,
    duration,
    muted,
    order,
    gain,
    pan,
    fades,
    eq,
    solo,
    gate = null,
    compressor = null,
    deesser = null,
    automation = {},
    lanes = null
  }
) {
  const bands = eq && (eq.on || automation['eq.on']) ? eq.bands : [];
  return [
    record(RECORD.VOICE_PLACE, slot, [start, offset, length, duration, muted ? 1 : 0, order]),
    record(RECORD.VOICE_MIX, slot, [gain, pan]),
    // Before the slots: a de-esser with no amount of its own plays when a lane may give it one
    ...(lanes ? [lanesRecord(slot, lanes)] : []),
    record(RECORD.VOICE_FADES, slot, [
      fades.in,
      CURVES[/** @type {keyof typeof CURVES} */ (fades.inCurve)] ?? 1,
      fades.out,
      CURVES[/** @type {keyof typeof CURVES} */ (fades.outCurve)] ?? 1
    ]),
    record(RECORD.VOICE_EQ, slot, [bands.length]),
    ...bands.map(band =>
      record(RECORD.VOICE_BAND, slot, [
        BAND_TYPES[band.type],
        band.frequency,
        band.gain,
        band.q,
        band.slope ?? 12,
        band.on ? 1 : 0
      ])
    ),
    listenRecord(slot, solo),
    ...dynamicsRecords(slot, { gate, compressor, deesser }, automation)
  ];
}

/**
 * A voice's lanes (ADR 027), written at `address` (lanes.js); none: count 0
 * @param {number} slot
 * @param {{ address: number, count: number }} lanes
 */
export const lanesRecord = (slot, { address, count }) =>
  record(RECORD.VOICE_LANES, slot, [count ? address : 0, count]);

/**
 * A voice's dynamics: each slot on with its values, or off (a slot that is off keeps its values
 * in the mixer, for its fade-out; the compressor's makeup is sent only while it is on). A slot
 * whose switch has a lane is on: the lane switches it.
 * @param {number} slot
 * @param {{ gate: import('../../../project/dynamics').Gate | null,
 *   compressor: import('../../../project/dynamics').Compressor | null,
 *   deesser: import('../../../project/dynamics').Deesser | null }} slots
 * @param {Record<string, unknown>} [automation]
 * @returns {MixerRecord[]}
 */
export function dynamicsRecords(slot, { gate, compressor, deesser }, automation = {}) {
  /** @template {{ on: boolean }} T @param {T | null} params @param {string} name */
  const on = (params, name) => (params && (params.on || automation[`${name}.on`]) ? params : null);
  const gateOn = on(gate, 'gate');
  const compressorOn = on(compressor, 'compressor');
  const deesserOn = on(deesser, 'deesser');
  return [
    record(
      RECORD.VOICE_GATE,
      slot,
      gateOn ? [1, gateOn.threshold, gateOn.depth, gateOn.attack, gateOn.hold, gateOn.release] : [0]
    ),
    record(
      RECORD.VOICE_COMPRESSOR,
      slot,
      compressorOn
        ? [
            compressorOn.place === 'beforeEq' ? 2 : 1,
            compressorOn.threshold,
            compressorOn.ratio,
            compressorOn.knee,
            compressorOn.attack,
            compressorOn.release
          ]
        : [0]
    ),
    ...(compressorOn ? [record(RECORD.VOICE_MAKEUP, slot, [compressorOn.makeup])] : []),
    record(RECORD.VOICE_DEESSER, slot, deesserOn ? [1, deesserOn.frequency, deesserOn.amount] : [0])
  ];
}

/**
 * A bus's place in the graph (ADR 028): the bus it goes to (null: the speakers, Master's), its
 * rank in the processing order, and whether a solo leaves it out (heard: false)
 * @param {number} slot
 * @param {{ output: number | null, rank: number, heard: boolean }} place
 */
export const busPlaceRecord = (slot, { output, rank, heard }) =>
  record(RECORD.BUS_PLACE, slot, [output === null ? 0 : output + 1, rank, heard ? 1 : 0]);

/**
 * A bus's fader (linear), balance and mute
 * @param {number} slot
 * @param {{ gain: number, pan: number, muted: boolean }} mix
 */
export const busMixRecord = (slot, { gain, pan, muted }) =>
  record(RECORD.BUS_MIX, slot, [gain, pan, muted ? 1 : 0]);

/**
 * A bus's effects, written at `address` (chainData)
 * @param {number} slot
 * @param {{ address: number, doubles: number }} chain
 */
export const busChainRecord = (slot, { address, doubles }) =>
  record(RECORD.BUS_CHAIN, slot, [address, doubles]);

/**
 * One of a bus's sends, by its slot: to a bus (null: none), dB, before the fader or after it
 * @param {number} slot
 * @param {number} send
 * @param {{ to: number | null, gain: number, pre: boolean }} values
 */
export const busSendRecord = (slot, send, { to, gain, pre }) =>
  record(RECORD.BUS_SEND, slot, [send, to === null ? 0 : to + 1, gain, pre ? 1 : 0]);

/** @param {number} slot */
export const busRemoveRecord = slot => record(RECORD.BUS_REMOVE, slot);

/**
 * The bus a voice goes to
 * @param {number} slot
 * @param {number} bus
 */
export const voiceRouteRecord = (slot, bus) => record(RECORD.VOICE_ROUTE, slot, [bus]);

/**
 * One of a voice's sends, by its slot: to a bus (null: none), dB, after its chain and pan
 * @param {number} slot
 * @param {number} send
 * @param {{ to: number | null, gain: number }} values
 */
export const voiceSendRecord = (slot, send, { to, gain }) =>
  record(RECORD.VOICE_SEND, slot, [send, to === null ? 0 : to + 1, gain]);

/**
 * Tap a voice, or a bus (its signal after its effects): the voice tap, its meter and its
 * dynamics' reductions follow it
 * @param {number} slot
 * @param {boolean} [bus]
 */
export const tapRecord = (slot, bus = false) => record(RECORD.TAP, slot, [bus ? 1 : 0]);

/**
 * A bus's effects as the mixer reads them (abi.h, BUS_CHAIN): their count, then for each its
 * slot, type, switch, and values
 * @param {Array<{ id: string, type: string, params: Record<string, any> }>} inserts - in order
 * @param {(id: string) => number} slotOf - each effect's slot, kept while it stays
 * @returns {Float64Array}
 */
export function chainData(inserts, slotOf) {
  const values = ({ type, params: p }) => {
    if (type === 'eq')
      return p.bands
        .filter(band => band.on)
        .flatMap(band => [
          BAND_TYPES[band.type],
          band.frequency,
          band.gain,
          band.q,
          band.slope ?? 12
        ]);
    if (type === 'gate') return [p.threshold, p.depth, p.attack, p.hold, p.release];
    if (type === 'compressor') return [p.threshold, p.ratio, p.knee, p.attack, p.release, p.makeup];
    if (type === 'deesser') return [p.frequency, p.amount];
    return [p.gain, p.ceiling, p.release];
  };
  const known = inserts.filter(insert => insert.type in INSERT);
  return Float64Array.from([
    known.length,
    ...known.flatMap(insert => {
      const numbers = values(insert);
      return [
        slotOf(insert.id),
        INSERT[/** @type {keyof typeof INSERT} */ (insert.type)],
        insert.params.on ? 1 : 0,
        numbers.length,
        ...numbers
      ];
    })
  ]);
}

/**
 * A compared clip's version (ADR 017 §3): heard or not (an equal-power fade over 20 ms where it
 * plays), and its match, dB (0 or less)
 * @param {number} slot
 * @param {{ heard: boolean, trim: number }} level
 */
export const levelRecord = (slot, { heard, trim }) =>
  record(RECORD.VOICE_LEVEL, slot, [heard ? 1 : 0, trim]);

/**
 * Hear one band alone (as lib/audio/eq.js's Listen: a band-pass at its frequency, its width for
 * peaks and notches), or the whole EQ again
 * @param {number} slot
 * @param {import('../../../project/eq').EqBand | null} band
 */
export const listenRecord = (slot, band) =>
  record(RECORD.VOICE_LISTEN, slot, [
    band ? 1 : 0,
    band?.frequency ?? 1000,
    band && (band.type === 'peaking' || band.type === 'notch') ? band.q : 1
  ]);

/**
 * @param {number} slot
 * @param {number} address
 * @param {number} channels
 * @param {number} frames
 * @param {boolean} ready
 */
export const sourceRecord = (slot, address, channels, frames, ready) =>
  record(RECORD.VOICE_SOURCE, slot, [address, channels, frames, 0, 0, ready ? 1 : 0]);

/**
 * A voice's audio read through rings from a source (a file the reader knows by this index);
 * null: it has none yet, or, `missing`, none will come (a play does not wait for it)
 * @param {number} slot
 * @param {number | null} source
 * @param {boolean} [missing]
 */
export const ringSourceRecord = (slot, source, missing = false) =>
  record(RECORD.VOICE_SOURCE, slot, [
    0,
    0,
    0,
    source === null ? 0 : source + 1,
    source === null && missing ? 1 : 0,
    source === null ? 0 : 1
  ]);

/**
 * A source read through rings: its channels and frames; 0 channels: gone
 * @param {number} index
 * @param {number} channels
 * @param {number} frames
 */
export const sourceInfoRecord = (index, channels, frames) =>
  record(RECORD.SOURCE, index, [channels, frames]);

/**
 * Rings added to the pool, their samples at `address` one after the other
 * @param {number} address
 * @param {number} count
 * @param {number} [samples]
 */
export const poolRecord = (address, count, samples = RING_SAMPLES) =>
  record(RECORD.POOL, -1, [address, count, samples]);

/**
 * The loop: the transport wraps from `end` to `start` (timeline frames) on the sample
 * @param {{ start: number, end: number } | null} range - frames; null: no loop
 */
export const loopRecord = range =>
  range ? record(RECORD.LOOP, -1, [1, range.end], range.start) : record(RECORD.LOOP, -1, [0, 0], 0);

/**
 * Frames primed before a play starts, how far ahead rings are assigned, and what a sliding ring
 * keeps behind its playhead
 * @param {{ priming: number, horizon: number, margin: number }} frames
 */
export const paramsRecord = ({ priming, horizon, margin }) =>
  record(RECORD.PARAMS, -1, [priming, horizon, margin]);

/**
 * A meter's readings at `at` (abi.h, MeterReading)
 * @param {WebAssembly.Memory} memory
 * @param {number} at
 * @returns {MeterReading}
 */
function readMeter(memory, at) {
  for (;;) {
    const sequence = Atomics.load(new Int32Array(memory.buffer, at, 1), 0);
    const values = new Float64Array(memory.buffer, at + 16, 9);
    const reading = {
      frames: Number(new BigInt64Array(memory.buffer, at + 8, 1)[0]),
      momentary: values[0],
      shortTerm: values[1],
      integrated: values[2],
      momentaryMax: values[3],
      shortTermMax: values[4],
      rangeLow: values[5],
      rangeHigh: values[6],
      truePeak: values[7],
      samplePeak: values[8]
    };
    if (!(sequence & 1) && Atomics.load(new Int32Array(memory.buffer, at, 1), 0) === sequence) {
      return reading;
    }
  }
}

/**
 * The main thread's side of a mixer running elsewhere (the audio thread): it sends groups through
 * the queue and reads the status and the taps
 */
export class MixerLink {
  #memory;
  #layout;
  #sequence = 0;
  /** @type {MixerRecord[][]} groups that did not fit yet, in order */
  #backlog = [];
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #retry;

  /**
   * @param {WebAssembly.Memory} memory
   * @param {MixerLayout} layout
   */
  constructor(memory, layout) {
    this.#memory = memory;
    this.#layout = layout;
  }

  get layout() {
    return this.#layout;
  }

  /**
   * A group, applied at once by the mixer (at `frame`, a timeline frame, or the next block):
   * its sequence number. A full queue keeps it, and the ones after it, for the next try.
   * @param {MixerRecord[]} records
   * @param {number} [frame]
   */
  send(records, frame = -1) {
    const sequence = ++this.#sequence;
    this.#backlog.push([...records, record(RECORD.COMMIT, -1, [sequence], frame)]);
    this.#flush();
    return sequence;
  }

  #flush() {
    clearTimeout(this.#retry);
    const header = new Uint32Array(this.#memory.buffer, this.#layout.queue, 2);
    while (this.#backlog.length) {
      const group = this.#backlog[0];
      const written = Atomics.load(header, 0);
      const read = Atomics.load(header, 1);
      if (group.length > QUEUE_RECORDS) throw new Error('A group larger than the queue');
      if (((written - read) >>> 0) + group.length > QUEUE_RECORDS) break;
      const view = new DataView(this.#memory.buffer);
      group.forEach((item, i) => {
        const slot = (written + i) % QUEUE_RECORDS;
        writeRecord(view, this.#layout.queue + QUEUE_HEADER + slot * RECORD_BYTES, item);
      });
      Atomics.store(header, 0, (written + group.length) >>> 0);
      this.#backlog.shift();
    }
    if (this.#backlog.length) this.#retry = setTimeout(() => this.#flush(), 16);
  }

  /**
   * What the mixer published after its last block, as one consistent set: read again while the
   * mixer was writing it
   */
  status() {
    const base = this.#layout.status;
    const frames = new BigInt64Array(this.#memory.buffer, base, 3);
    const values = new Int32Array(this.#memory.buffer, base + 24, 13);
    for (;;) {
      const sequence = Atomics.load(values, 0);
      const snapshot = {
        timelineFrame: Number(Atomics.load(frames, 0)),
        contextFrame: Number(Atomics.load(frames, 1)),
        auditionFrame: Number(Atomics.load(frames, 2)),
        transport: Atomics.load(values, 1),
        audition: Atomics.load(values, 2),
        applied: Atomics.load(values, 3),
        silenced: Atomics.load(values, 4),
        underruns: Atomics.load(values, 5),
        blocks: Atomics.load(values, 6),
        sounding: Atomics.load(values, 7),
        starts: Atomics.load(values, 8),
        rings: Atomics.load(values, 9),
        ringsFree: Atomics.load(values, 10),
        ringsWanted: Atomics.load(values, 11),
        latency: Atomics.load(values, 12)
      };
      if (!(sequence & 1) && Atomics.load(values, 0) === sequence) return snapshot;
    }
  }

  /**
   * The loudness meters' readings, each read whole (between two equal, even readings of its
   * sequence)
   * @returns {{ master: MeterReading, voice: MeterReading }}
   */
  meters() {
    return {
      master: readMeter(this.#memory, this.#layout.meters),
      voice: readMeter(this.#memory, this.#layout.meters + METER_READING_BYTES)
    };
  }

  /**
   * The most each kind of the tapped voice's or bus's dynamics reduced (dB, 0 or more: gate,
   * compressor, de-esser), and Master's limiter, in the blocks written from `since` on (at most
   * the ring's last 256), and where the next read starts
   * @param {number} since - a `next` given before; 0 the first time
   * @returns {{ most: [number, number, number, number], next: number }}
   */
  reductions(since) {
    const base = this.#layout.reductions;
    const written = Atomics.load(new Uint32Array(this.#memory.buffer, base, 1), 0);
    const blocks = new Float32Array(
      this.#memory.buffer,
      base + 8,
      REDUCTION_BLOCKS * REDUCTION_VALUES
    );
    /** @type {[number, number, number, number]} */
    const most = [0, 0, 0, 0];
    for (let n = Math.max(since, written - REDUCTION_BLOCKS); n < written; n++) {
      const at = (n % REDUCTION_BLOCKS) * REDUCTION_VALUES;
      for (let k = 0; k < REDUCTION_VALUES; k++) most[k] = Math.max(most[k], blocks[at + k]);
    }
    return { most, next: written };
  }

  /**
   * Each bus's levels after its fader since the last read, by its index (abi.h, BusLevels): the
   * largest peak of each channel and the largest block RMS, linear; read and cleared at once
   * @returns {Array<{ peakLeft: number, peakRight: number, rms: number }>}
   */
  levels() {
    const words = new Int32Array(this.#memory.buffer, this.#layout.levels, 3 * MAX_BUSES);
    const bits = new Int32Array(1);
    const value = new Float32Array(bits.buffer);
    const take = (/** @type {number} */ at) => {
      bits[0] = Atomics.exchange(words, at, 0);
      return value[0];
    };
    return Array.from({ length: MAX_BUSES }, (_, bus) => ({
      peakLeft: take(bus),
      peakRight: take(MAX_BUSES + bus),
      rms: take(2 * MAX_BUSES + bus)
    }));
  }

  /** The tapped voice's last `frames` frames after its EQ, mixed to mono (oldest first) */
  voiceTap(frames) {
    const base = this.#layout.taps;
    const written = Atomics.load(new Uint32Array(this.#memory.buffer, base, 1), 0);
    const ring = new Float32Array(
      this.#memory.buffer,
      base + voiceRingOffset(),
      VOICE_TAP_FRAMES * 2
    );
    const out = new Float32Array(frames);
    for (let i = 0; i < frames; i++) {
      const slot = ((written - frames + i) >>> 0) & (VOICE_TAP_FRAMES - 1);
      out[i] = (ring[slot * 2] + ring[slot * 2 + 1]) / 2;
    }
    return out;
  }

  /** How many frames the master tap has written (they only grow) */
  masterWritten() {
    return Atomics.load(new Uint32Array(this.#memory.buffer, this.#layout.taps + 8, 1), 0);
  }

  /**
   * A block of the master, by its first frame in the tap's count: where it was heard from, or
   * null when the mixer has written over it since (the ring holds the last MASTER_TAP_FRAMES)
   * @param {number} at
   */
  #blockInfo(at) {
    const slot = (at & (MASTER_TAP_FRAMES - 1)) / BLOCK;
    const view = new DataView(
      this.#memory.buffer,
      this.#layout.taps + 16 + slot * BLOCK_INFO_BYTES
    );
    const info = {
      frame: Number(view.getBigInt64(0, true)),
      timeline: view.getBigInt64(8, true),
      after: Number(view.getBigInt64(16, true)),
      split: view.getInt32(24, true),
      play: view.getInt32(28, true)
    };
    // The mixer writes the block after the last one published into the slot of the oldest
    if (this.masterWritten() - at > MASTER_TAP_FRAMES - BLOCK) return null;
    return { ...info, timeline: info.timeline === -(2n ** 63n) ? null : Number(info.timeline) };
  }

  /**
   * The master's blocks from frame `from` (of the tap's count) to `to`: each with its context
   * frame, its timeline frame (null while stopped; from `split` on, a loop wrapped to `after`)
   * and its two channels. Blocks written over meanwhile are left out.
   * @param {number} from
   * @param {number} to
   */
  masterBlocks(from, to) {
    const ring = new Float32Array(
      this.#memory.buffer,
      this.#layout.taps + masterRingOffset(),
      MASTER_TAP_FRAMES * 2
    );
    const blocks = [];
    for (let at = from; at < to; at += BLOCK) {
      const slot = at & (MASTER_TAP_FRAMES - 1);
      const left = new Float32Array(BLOCK);
      const right = new Float32Array(BLOCK);
      for (let i = 0; i < BLOCK; i++) {
        left[i] = ring[(slot + i) * 2];
        right[i] = ring[(slot + i) * 2 + 1];
      }
      const info = this.#blockInfo(at);
      if (info) blocks.push({ ...info, channels: [left, right] });
    }
    return blocks;
  }

  /**
   * The timeline frame heard at a context frame, through the blocks the mixer published: exact
   * across a loop's wrap and a seek. Null while that frame was not playing (or played for
   * another play than `play`), or is not in the last blocks.
   * @param {number} contextFrame - may be fractional
   * @param {number} [play] - the id given with the PLAY record
   * @returns {number | null}
   */
  timelineAt(contextFrame, play) {
    const written = this.masterWritten();
    for (
      let at = written - BLOCK;
      at >= 0 && written - at <= MASTER_TAP_FRAMES - BLOCK;
      at -= BLOCK
    ) {
      const info = this.#blockInfo(at);
      if (!info) return null;
      if (contextFrame >= info.frame + BLOCK) return null;
      if (contextFrame < info.frame) continue;
      if (info.timeline === null || (play !== undefined && info.play !== play)) return null;
      const inside = contextFrame - info.frame;
      return inside < info.split ? info.timeline + inside : info.after + (inside - info.split);
    }
    return null;
  }
}

/** Where the taps' rings start in the Taps struct (abi.h) */
const voiceRingOffset = () => 16 + MASTER_TAP_BLOCKS * BLOCK_INFO_BYTES;
const masterRingOffset = () => voiceRingOffset() + VOICE_TAP_FRAMES * 2 * 4;

/**
 * A mixer on this thread, for offline renders (the export, tests): its instance, its heap, and the
 * sources copied once
 */
export class OfflineMixer {
  /** @type {MixerInstance} */
  instance;
  /** @type {Heap} */
  heap;
  #sampleRate;

  /**
   * @param {BufferSource | WebAssembly.Module} bytes
   * @param {{ sampleRate: number, maxBytes?: number }} options
   */
  constructor(bytes, { sampleRate, maxBytes = 1 << 30 }) {
    this.#sampleRate = sampleRate;
    this.instance = createInstance(bytes, createMemory(maxBytes));
    this.heap = new Heap(this.instance.memory, this.instance.layout.heap);
    this.instance.init(sampleRate);
  }

  get memory() {
    return this.instance.memory;
  }

  /** A new plan: the old one and its memory go */
  reset() {
    this.heap.clear();
    this.instance.init(this.#sampleRate);
  }

  /** @param {MixerRecord[]} records */
  apply(records) {
    this.instance.apply(this.heap, records);
  }

  /**
   * The mix from `fromFrame` for `frames`, played from there: [left, right]
   * @param {number} fromFrame
   * @param {number} frames
   */
  render(fromFrame, frames) {
    const left = new Float32Array(frames);
    const right = new Float32Array(frames);
    this.apply([record(RECORD.PLAY, -1, [0], fromFrame)]);
    for (let at = 0, block = 0; at < frames; at += BLOCK, block++) {
      const [l, r] = this.instance.process(block * BLOCK);
      const count = Math.min(BLOCK, frames - at);
      left.set(l.subarray(0, count), at);
      right.set(r.subarray(0, count), at);
    }
    this.apply([record(RECORD.PAUSE, -1, [], 0)]);
    return [left, right];
  }

  /** What the mixer published after its last block */
  status() {
    return new MixerLink(this.memory, this.instance.layout).status();
  }
}
