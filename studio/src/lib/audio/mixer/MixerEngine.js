// @ts-check

import AudioProcessor from '../AudioProcessor';
import { AudioError } from '../errors/AudioError';
import { PROJECT_RATE, audioContext, resume, toFrames } from '../engine/context';
import { regionOf } from '../engine/sources';
import { MASTER, eqOf, insertOf } from '../../../project/mix';
import { stemMix } from '../../../project/mixStems';
import { LIMITER_FIELDS } from '../../../project/dynamics';
import { findGain } from './matchTarget';
import { mediaBands } from '../engine/media';
import { bufferToColumns, canDrawAt, peaksToColumns } from '../peaks';
import { renderId } from '../renderId';
import {
  AUDITION,
  BLOCK,
  DYNAMICS_RECORDS,
  Heap,
  MASTER_TAP_FRAMES,
  METER,
  MixerLink,
  RECORD,
  RING_SAMPLES,
  createMemory,
  busChainRecord,
  busMixRecord,
  busPlaceRecord,
  busRemoveRecord,
  busSendRecord,
  chainData,
  lanesRecord,
  MAX_BUS_INSERTS,
  MAX_BUSES,
  MAX_SENDS,
  levelRecord,
  listenRecord,
  loopRecord,
  paramsRecord,
  poolRecord,
  record,
  ringSourceRecord,
  sourceChannels,
  sourceInfoRecord,
  tapRecord,
  voiceRecords,
  voiceRouteRecord,
  voiceSendRecord
} from './module';
import { FFT_SIZE, createSpectrum } from './spectrum';
import { laneData, sameLanes } from './lanes';
import { loudnessOf } from './loudness';
// Bundled with what it imports: as a plain file the build inlines it, and a worklet loaded from a
// data: URL cannot import ./module.js
import WORKLET_URL from './mixer-worklet.js?worker&url';

/**
 * @typedef {import('../../../project/mix').Mix} Mix
 * @typedef {import('../../../project/mix').ClipEntry} ClipEntry
 * @typedef {import('../../../project/eq').EqBand} EqBand
 * @typedef {import('../engine/types').AudioLoader} AudioLoader
 * @typedef {import('../engine/types').ClipStatus} ClipStatus
 * @typedef {import('../engine/types').EngineStatus} EngineStatus
 * @typedef {import('../engine/types').Loudness} Loudness
 * @typedef {import('../engine/types').LoudnessTap} LoudnessTap
 * @typedef {import('../engine/types').ReductionTap} ReductionTap
 * @typedef {import('../engine/types').CompareStatus} CompareStatus
 * @typedef {import('../engine/types').CompareLoudness} CompareLoudness
 * @typedef {import('../engine/types').Recording} Recording
 * @typedef {import('../../../ui/waveform/Waveform').WaveformSource} WaveformSource
 *
 * What to render (ADR 022): a range, seconds; the mix (`master`, by default) or one of its
 * stems, through Master's chain alone with `masterChain`; the signal stops it (the generator
 * then throws its reason); `onLoudness` gets Master's meter over the range
 * @typedef {{ start?: number, end: number, target?: 'master' | import('../../../project/mixStems').Stem,
 *   masterChain?: boolean, signal?: AbortSignal,
 *   onLoudness?: (loudness: Loudness) => void }} RenderOptions
 */

/**
 * @typedef {Object} VoiceFile - the frames of a source a voice plays
 * @property {string} id - the file: a library audio, or a render of it
 * @property {number} index - the source, as the mixer and the reader know it
 * @property {number} offset - its first frame in the file
 * @property {number} length - frames
 *
 * @typedef {Object} Voice
 * @property {string} id
 * @property {number} slot - its voice in the mixer
 * @property {ClipEntry} base - the clip as the mix has it
 * @property {ClipEntry | null} preview - laid over it, not in the project
 * @property {string} key - the source its audio is, or is being made, for
 * @property {VoiceFile | null} file - null until its audio is found, or rendered
 * @property {EqBand | null} solo
 * @property {unknown} sentEq - the EQ the mixer has, to send only a change
 * @property {EqBand | null} sentSolo
 * @property {Record<DynamicsSlot, unknown>} sentDynamics - its dynamics slots as the mixer has
 *   them (null: off), to send only a change
 * @property {Record<string, Array<[number, number]>>} sentLanes - its lanes as the mixer has them
 * @property {number | null} lanes - where they are in the mixer's memory
 * @property {number | null} route - the bus it goes to, as the mixer has it (ADR 028)
 * @property {unknown} sentSends - its sends as the mixer has them
 * @property {Map<string, number>} sendSlots - each send's slot, by the bus it goes to
 * @property {Voice | null} [twin] - while its clip is compared: the voice of the clip as committed
 * @property {Voice} [of] - a twin's: the clip's voice it is the committed version of
 *
 * @typedef {Object} BusState - a bus of the mix in the mixer (ADR 028)
 * @property {number} slot - Master's is 0
 * @property {import('../../../project/mix').BusMix | null} sent - as the mixer has it
 * @property {number} rank - its place in the processing order, as sent
 * @property {unknown} sentInserts - its effects as the mixer has them
 * @property {Map<string, number>} inserts - each effect's slot, by its id
 * @property {Map<string, number>} sends - each send's slot, by the bus it goes to
 *
 * @typedef {Object} Compare - a clip compared (ADR 017 §3): its voice plays the clip with its
 *   draft (After), its twin the clip as committed (Before); one is heard
 * @property {string} clipId
 * @property {Voice} voice
 * @property {Voice} twin
 * @property {'before' | 'after'} hearing
 * @property {boolean} match
 * @property {{ before: number, after: number }} trims - dB, 0 or less: the louder version turned down
 * @property {CompareLoudness} loudness
 * @property {ReturnType<typeof setTimeout> | undefined} timer - a measure waiting for the draft to settle
 * @property {AbortController | null} controller - the measure under way
 *
 * @typedef {Object} RingOptions - frames; the reader's and the mixer's (ADR 016, section 3)
 * @property {number} [samples] - of a ring: its frames are that over the source's channels
 * @property {number} [priming] - written before a play starts
 * @property {number} [horizon] - how far ahead of the playhead rings are assigned
 * @property {number} [margin] - kept behind the playhead in a ring that slides
 * @property {number} [lowWater] - a sliding ring is refilled below this much ahead
 * @property {number} [chunk] - read at a time
 * @property {'sync' | 'slice' | 'reader'} [method] - how files are read; the reader's choice by default
 */

const MODULE_URL = new URL('./mixer.wasm', import.meta.url);

/** @typedef {'gate' | 'compressor' | 'deesser'} DynamicsSlot */
/** @type {DynamicsSlot[]} */
const DYNAMICS_SLOTS = ['gate', 'compressor', 'deesser'];
/** The record types of a voice's dynamics */
/** @type {Set<number>} */
const DYNAMICS_TYPES = new Set(Object.values(DYNAMICS_RECORDS).flat());
/** A draft that stops changing for this long is measured, ms */
const MATCH_AFTER = 300;
/** A compared clip's version is removed once it has faded out (20 ms), ms */
const TWIN_GONE_AFTER = 60;
/** The shortest part of a clip Match loudness measures, s: shorter, the whole clip */
const SHORTEST_MATCH = 3;
/** Under this a version is silence for the meter's gate (BS.1770): nothing to match, LUFS */
const MATCH_FLOOR = -70;

/** A voice's dynamics as a fresh mixer has them: all off */
const NO_DYNAMICS = () => ({ gate: null, compressor: null, deesser: null });
/** A bus removed is gone from the mixer once it has faded out (10 ms), ms */
const BUS_GONE_AFTER = 60;

/**
 * Sends as records, each kept on its slot while it stays (by the bus it goes to): those gone
 * stopped, the others set
 * @param {Map<string, number>} slots - changed in place
 * @param {Array<{ to: string, gain: number, pre?: boolean }>} sends
 * @param {(slot: number, values: { to: number | null, gain: number, pre: boolean }) => import('./module').MixerRecord} make
 * @param {(id: string) => number} slotOf - a bus's slot
 */
function sendRecords(slots, sends, make, slotOf) {
  const wanted = new Set(sends.map(send => send.to));
  /** @type {import('./module').MixerRecord[]} */
  const records = [];
  for (const [to, slot] of slots) {
    if (wanted.has(to)) continue;
    slots.delete(to);
    records.push(make(slot, { to: null, gain: 0, pre: false }));
  }
  for (const send of sends) {
    let slot = slots.get(send.to);
    if (slot === undefined) {
      const taken = new Set(slots.values());
      slot = Array.from({ length: MAX_SENDS }, (_, i) => i).find(each => !taken.has(each)) ?? 0;
      slots.set(send.to, slot);
    }
    records.push(make(slot, { to: slotOf(send.to), gain: send.gain, pre: Boolean(send.pre) }));
  }
  return records;
}

/** A voice's lanes in the mixer's memory, to free with it */
const lanesOf = (/** @type {{ lanes: number | null }} */ { lanes }) =>
  lanes === null ? [] : [lanes];

/** How long a play waits for the audio of its first second, s (ADR 016) */
const START_LIMIT = 2;
/** The mixer's memory to begin with; then the need plus half (ADR 016) */
const FIRST_MEMORY = 256 << 20;
/** Rings to begin with, and the fewest added when the mixer wants more */
const FIRST_RINGS = 32;
const MORE_RINGS = 16;
/** The rings' parameters at 48 kHz (ADR 016, section 3), measured in stage 3 */
const RINGS = {
  samples: RING_SAMPLES,
  priming: 24000,
  horizon: 48000,
  margin: 12000,
  lowWater: 72000,
  chunk: 16384
};
/** How often the status, the audition and the frees are checked, ms */
const POLL = 20;
/** A source no voice plays is forgotten this long after the mixer let it go, ms */
const FORGET_AFTER = 200;
/** How often playback is checked against the wall clock, ms; a second over 1.05 s ran late */
const LOAD_CHECK = 1000;
const LATE = 1.05;

/**
 * The most spans that overlap at any time
 * @param {Array<[number, number]>} spans - [start, end)
 */
const mostAtOnce = spans => {
  const edges = spans.flatMap(([from, to]) => [
    [from, 1],
    [to, -1]
  ]);
  // At the same time an end comes before a start: [0, 1) and [1, 2) never overlap
  edges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let most = 0;
  for (const [, change] of edges) most = Math.max(most, (now += change));
  return most;
};

/** @type {Promise<ArrayBuffer> | null} */
let moduleBytes = null;
const fetchModule = () =>
  (moduleBytes ??= fetch(MODULE_URL).then(response => {
    if (!response.ok) throw new Error(`The mixer module did not load (${response.status})`);
    return response.arrayBuffer();
  }));

/**
 * The audio engine on the WASM mixer (ADR 016): ADR 015's interface. A clip's audio is frames of
 * a conformed file, read by the reader worker into the rings the mixer asks for: none of it is
 * decoded, or held whole, here.
 */
export class MixerEngine {
  /** @type {AudioLoader} */
  #loader;
  /** @type {Required<Omit<RingOptions, 'method'>> & { method?: 'sync' | 'slice' | 'reader' }} */
  #rings;
  /** @type {Map<string, Voice>} */
  #voices = new Map();
  /** @type {number[]} */
  #freeSlots = Array.from({ length: 1024 }, (_, i) => 1023 - i);
  /** The files voices play, by id: each a source index for the mixer and the reader */
  /** @type {Map<string, { index: number, refs: number, uuid: string, channels: number, frames: number }>} */
  #sources = new Map();
  /** @type {number[]} */
  #freeSources = [];
  #nextSource = 0;
  /** Renders being made, by id */
  /** @type {Map<string, Promise<void>>} */
  #rendering = new Map();
  /**
   * Slots, sources, buses and memory (lanes, effects) the mixer may still read: freed once it
   * applied the group after them
   * @type {Array<{ sequence: number, at: number, slots: number[], source: string | null, blocks?: number[], buses?: number[] }>}
   */
  #leaving = [];
  /** Memory the group being built replaces (lanes, a bus's effects): freed once it is applied */
  /** @type {number[]} */
  #blocksGone = [];
  /** Buses the group being built removes: their slots free once they have faded out */
  /** @type {number[]} */
  #busesGone = [];
  /** The mix's buses in the mixer, by id (ADR 028) */
  /** @type {Map<string, BusState>} */
  #buses = new Map();
  /** @type {number[]} */
  #freeBusSlots = Array.from({ length: MAX_BUSES - 1 }, (_, i) => MAX_BUSES - 1 - i);
  /** @type {Mix | null} the last mix: a mixer started or rebuilt gets its buses */
  #mix = null;
  #edgeFade = 0;
  /** @type {{ start: number, end: number } | null} seconds */
  #loop = null;
  #playing = false;
  #position = 0;
  #playId = 0;
  /** @type {{ node: AudioWorkletNode, memory: WebAssembly.Memory, maxBytes: number, link: MixerLink, heap: Heap } | null} */
  #mixer = null;
  /** @type {Worker | null} */
  #reader = null;
  /** @type {'sync' | 'slice' | 'reader' | null} how the reader reads files, once it has started */
  #readMethod = null;
  /** @type {Promise<void> | null} */
  #starting = null;
  /** Groups sent before the mixer started */
  /** @type {Array<import('./module').MixerRecord[]>} */
  #early = [];
  /** @type {{ clipId: string, onEnded?: () => void } | null} */
  #audition = null;
  #auditionToken = 0;
  /**
   * What the mixer taps (one at a time), for a clip's or a bus's spectrum, loudness and
   * dynamics: `v` and a voice's slot, or `b` and a bus's
   * @type {string | null}
   */
  #tapped = null;
  /** @type {Compare | null} */
  #compare = null;
  /** Each version's integrated loudness (LUFS) over a range, by its mix entry: measured once */
  /** @type {WeakMap<import('../../../project/mix').ClipMix, Map<string, number>>} */
  #measured = new WeakMap();
  /** @type {Map<string, ReturnType<typeof createSpectrum>>} */
  #spectra = new Map();
  /** @type {EngineStatus} */
  #status = { clips: {}, playback: { overloaded: false, behindMs: 0, glitches: null } };
  /** @type {Set<(status: EngineStatus) => void>} */
  #listeners = new Set();
  /** @type {ReturnType<typeof setInterval> | undefined} */
  #poll;
  /** @type {ReturnType<typeof setInterval> | undefined} */
  #loadCheck;
  #lastSequence = 0;
  /** The pool cannot grow in this memory: the mixer is rebuilt with more once stopped */
  #outgrown = false;

  /**
   * @param {{ loader: AudioLoader, rings?: RingOptions }} options - loader: where clips' audio
   *   is; rings: the rings' parameters, for tests and measures
   */
  constructor({ loader, rings = {} }) {
    this.#loader = loader;
    this.#rings = { ...RINGS, ...rings };
  }

  /**
   * Follow a mix: voices come and go with its clips, a changed clip is updated in place
   * @param {Mix} mix
   */
  setMix(mix) {
    const edge = mix.edgeFade ?? 0;
    if (edge !== this.#edgeFade) {
      this.#edgeFade = edge;
      this.#send([record(RECORD.EDGE, -1, [edge])]);
    }
    // The buses first: the clips go to them
    this.#mix = mix;
    this.#setBuses(mix);
    for (const id of this.#voices.keys()) {
      if (!mix.clips[id]) this.#remove(id);
    }

    const added = [];
    for (const [id, clip] of Object.entries(mix.clips)) {
      const entry = { key: clip.source, source: mix.sources[clip.source], clip };
      const voice = this.#voices.get(id);
      if (!voice) {
        added.push(this.#add(id, entry));
      } else if (voice.base.clip !== clip) {
        voice.base = entry;
        if (!voice.preview) this.#update(voice);
        if (voice.twin) {
          voice.twin.base = entry;
          this.#update(voice.twin);
          this.#matchLater();
        }
      }
    }
    if (added.length) this.#placeAll();
  }

  /**
   * Hear a clip as given, not as the mix has it; null hears the mix again
   * @param {string} clipId
   * @param {ClipEntry | null} entry
   */
  setPreview(clipId, entry) {
    const voice = this.#voices.get(clipId);
    if (!voice) return;
    voice.preview = entry;
    this.#update(voice);
    if (voice.twin) this.#matchLater();
  }

  /**
   * Compare a clip as committed (Before) with its draft (After, the clip's preview), or stop
   * (null): two voices play it in sync, one heard (ADR 017 §3). With `match`, the louder
   * version is turned down to the other's integrated loudness.
   * @param {string | null} clipId
   * @param {{ match?: boolean }} [options]
   */
  compare(clipId, { match = true } = {}) {
    if (this.#compare?.clipId === clipId) {
      this.setMatch(match);
      return;
    }
    this.#endCompare();
    const voice = clipId === null ? null : this.#voices.get(clipId);
    if (!clipId || !voice) return;
    const slot = this.#freeSlots.pop();
    if (slot === undefined) throw new Error('The mixer has no voice left');
    /** @type {Voice} */
    const twin = {
      id: clipId,
      of: voice,
      slot,
      base: voice.base,
      preview: null,
      key: voice.base.key,
      file: null,
      solo: null,
      sentEq: null,
      sentSolo: null,
      sentDynamics: NO_DYNAMICS(),
      sentLanes: {},
      lanes: null,
      route: null,
      sentSends: null,
      sendSlots: new Map()
    };
    voice.twin = twin;
    this.#compare = {
      clipId,
      voice,
      twin,
      hearing: 'after',
      match,
      trims: { before: 0, after: 0 },
      loudness: { state: 'off', down: null, db: 0, before: null, after: null },
      timer: undefined,
      controller: null
    };
    // Unheard from its first block: Before starts from rest without being heard
    this.#send(this.#levelsOf(twin));
    this.#load(twin);
    this.#matchLater();
  }

  /**
   * Which version of the compared clip is heard: a 20 ms equal-power crossfade, at the same
   * place in it
   * @param {'before' | 'after'} side
   */
  hear(side) {
    const compare = this.#compare;
    if (!compare || compare.hearing === side) return;
    compare.hearing = side;
    this.#send([...this.#levelsOf(compare.twin), ...this.#levelsOf(compare.voice)]);
    this.#showCompare();
  }

  /**
   * Match the compared versions' loudness, or not
   * @param {boolean} match
   */
  setMatch(match) {
    const compare = this.#compare;
    if (!compare || compare.match === match) return;
    compare.match = match;
    this.#matchLater();
  }

  /**
   * Hear only the frequencies around a band of a clip's EQ, or everything again (null)
   * @param {string} clipId
   * @param {EqBand | null} band
   */
  listen(clipId, band) {
    const voice = this.#voices.get(clipId);
    if (!voice) return;
    voice.solo = band;
    voice.sentSolo = band;
    this.#send([listenRecord(voice.slot, band)]);
  }

  /**
   * Play the timeline from a time: the mixer starts once the rings of the first second are primed
   * (at most START_LIMIT later)
   * @param {number} [time] - timeline seconds
   */
  play(time = this.#position) {
    if (this.#playing) return;
    resume();
    this.#playing = true;
    this.#position = time;
    this.#playId = (this.#playId % 0x7fffffff) + 1;
    const { sampleRate } = audioContext();
    this.#send([
      record(
        RECORD.PLAY,
        -1,
        [Math.round(START_LIMIT * sampleRate), this.#playId],
        toFrames(time, sampleRate)
      )
    ]);
    this.#watchLoad();
  }

  /**
   * Stop the timeline (a 4 ms fade, in the mixer) and stand at a time
   * @param {number} time - timeline seconds
   */
  pause(time) {
    clearInterval(this.#loadCheck);
    this.#playing = false;
    this.#position = time;
    this.#send([record(RECORD.PAUSE, -1, [], toFrames(time, PROJECT_RATE))]);
    if (this.#outgrown) this.#rebuild();
  }

  /** @param {number} time - timeline seconds */
  seek(time) {
    this.pause(time);
  }

  stop() {
    this.pause(0);
  }

  /**
   * Loop a range of the timeline, or none: the mixer wraps from its end to its start on the
   * sample, with the transport's 4 ms fades around the wrap
   * @param {{ start: number, end: number } | null} range - seconds
   * @returns {boolean} true: this engine wraps by itself, the transport does not have to
   */
  setLoop(range) {
    this.#loop = range;
    this.#send([this.#loopRecord()]);
    // Match loudness measures the part that plays
    if (this.#compare) this.#matchLater();
    return true;
  }

  #loopRecord() {
    const { sampleRate } = audioContext();
    const range = this.#loop;
    return loopRecord(
      range && { start: toFrames(range.start, sampleRate), end: toFrames(range.end, sampleRate) }
    );
  }

  /**
   * The timeline time being heard now: the frame at the speakers, through the blocks the mixer
   * published for this play, so it is exact across a loop's wrap. Null while it does not play,
   * and until its first frame is heard.
   * @returns {number | null} timeline seconds
   */
  heardTime() {
    if (!this.#playing || !this.#mixer) return null;
    const context = audioContext();
    const { contextTime, performanceTime } = context.getOutputTimestamp();
    if (contextTime === undefined || performanceTime === undefined) return null;
    const heard = contextTime + (performance.now() - performanceTime) / 1000;
    const frame = this.#mixer.link.timelineAt(heard * context.sampleRate, this.#playId);

    return frame === null ? null : frame / context.sampleRate;
  }

  /**
   * Render a mix offline (ADR 016, section 7): renderPieces gathered into one buffer
   * @param {Mix} mix
   * @param {RenderOptions} range
   * @returns {Promise<AudioBuffer>}
   */
  async renderOffline(mix, range) {
    const first = toFrames(range.start ?? 0, PROJECT_RATE);
    const length = Math.max(1, toFrames(range.end, PROJECT_RATE) - first);
    const output = new AudioBuffer({ length, numberOfChannels: 2, sampleRate: PROJECT_RATE });
    let at = 0;
    for await (const [left, right] of this.renderPieces(mix, range)) {
      output.copyToChannel(left, 0, at);
      output.copyToChannel(right, 1, at);
      at += left.length;
    }
    return output;
  }

  /**
   * Render a mix offline in a worker with its own module and memory, reading the clips' files
   * through rings as playback does (ADR 016, section 7), handed on in pieces of about a second:
   * [left, right] at the project's rate. Exactly the range asked for: a tail still ringing at its
   * end fades out over the edge rule's 4 ms. The whole mix is never in memory.
   *
   * The mix, or one of its stems (ADR 022, `stemsOf`): that bus's signal as it reaches Master,
   * with what feeds it, through Master's chain alone with `masterChain`. Master's meter measures
   * what is rendered, before the edge rule's fade, as `measure()` does: `onLoudness` gets it
   * before the last piece.
   * @param {Mix} mix
   * @param {RenderOptions} range
   * @returns {AsyncGenerator<[Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]>}
   */
  async *renderPieces(mix, range) {
    const { target = 'master', masterChain = false, onLoudness } = range;
    const rendered = target === 'master' ? mix : stemMix(mix, target, { masterChain });
    const { worker, answer } = await this.#startExport(rendered, range, null);
    try {
      worker.postMessage({ type: 'next' });
      for (let done = false; !done;) {
        const piece = await answer();
        done = piece.done;
        // The next piece renders while this one is written: two at most in memory
        if (!done) worker.postMessage({ type: 'next' });
        else onLoudness?.(loudnessOf(piece.master, PROJECT_RATE));
        yield [piece.left, piece.right];
      }
    } finally {
      worker.terminate();
    }
  }

  /**
   * Match target (ADR 018 §5b): the gain into Master's limiter, on with its ceiling kept, that
   * brings a range's integrated loudness to `target`, found by measuring it in the export's
   * worker (`findGain`). The mix and the project stay as they are: applying it is the caller's
   * command (`bus.setInsert` on Master's limiter: on, gain).
   * @param {Mix} mix
   * @param {{ target: number, range: { start?: number, end: number },
   *   maxReduction?: number, signal?: AbortSignal }} options - target: LUFS; range: seconds;
   *   maxReduction: LU (MAX_REDUCTION by default); the signal stops it (it then throws its reason)
   * @returns {Promise<import('./matchTarget').MatchResult>}
   */
  async matchTarget(mix, { target, range: { start = 0, end }, maxReduction, signal }) {
    const master = mix.buses[MASTER];
    const limiter = master.inserts.find(insert => insert.type === 'limiter');
    if (!limiter) throw new Error('Master has no limiter');
    const { gain } = LIMITER_FIELDS;
    /** The mix with Master's limiter off, or on at a gain */
    const limited = (/** @type {number | null} */ at) => ({
      ...mix,
      buses: {
        ...mix.buses,
        [MASTER]: {
          ...master,
          inserts: master.inserts.map(insert =>
            insert === limiter
              ? { ...insert, params: { ...insert.params, on: at !== null, gain: at ?? 0 } }
              : insert
          )
        }
      }
    });
    return findGain({
      target,
      ceiling: limiter.params.ceiling,
      gains: { min: gain.min, max: gain.max, current: limiter.params.gain },
      maxReduction,
      measure: at => this.measure(limited(at), { start, end, signal })
    });
  }

  /**
   * The loudness of a range of a mix, measured offline as the export renders it (ADR 024): the
   * master's, or a clip's after its gain, fades and EQ, the clip alone (muted or not), from
   * `start` to `end` exactly.
   * @param {Mix} mix
   * @param {{ start?: number, end: number, target?: string, signal?: AbortSignal }} range -
   *   seconds; target: 'master' (by default) or a clip's id
   * @returns {Promise<Loudness>}
   */
  async measure(mix, { start = 0, end, target = 'master', signal }) {
    const clip = target === 'master' ? null : target;
    const { worker, answer } = await this.#startExport(mix, { start, end, signal }, clip);
    try {
      worker.postMessage({ type: 'measure' });
      const { master, voice } = await answer();
      return loudnessOf(clip === null ? master : voice, PROJECT_RATE);
    } finally {
      worker.terminate();
    }
  }

  /**
   * The export's worker, started on a range of a mix: all its clips, or one alone and tapped
   * @param {Mix} mix
   * @param {{ start?: number, end: number, signal?: AbortSignal }} range
   * @param {string | null} clip
   * @returns {Promise<{ worker: Worker, answer: () => Promise<any> }>}
   */
  async #startExport(mix, { start = 0, end, signal }, clip) {
    const first = toFrames(start, PROJECT_RATE);
    const length = Math.max(1, toFrames(end, PROJECT_RATE) - first);
    const plan = await this.#exportPlan(mix, start, end, clip);
    signal?.throwIfAborted();

    const worker = new Worker(new URL('./export.worker.js', import.meta.url), { type: 'module' });
    // Its answers in order, kept until asked for: one may come before it is awaited
    /** @type {Array<{ data?: any, error?: Error }>} */
    const answers = [];
    /** @type {((answer: { data?: any, error?: Error }) => void) | null} */
    let waiting = null;
    const arrive = (/** @type {{ data?: any, error?: Error }} */ arrived) => {
      if (waiting) waiting(arrived);
      else answers.push(arrived);
    };
    worker.onmessage = ({ data }) =>
      arrive(data.type === 'failed' ? { error: new Error(data.message) } : { data });
    worker.onerror = event =>
      arrive({ error: new Error(event.message || 'The export did not start') });
    /** The worker's next answer; a failure, or the signal (also one given already), rejects it */
    const answer = () =>
      new Promise((resolve, reject) => {
        const aborted = () => {
          waiting = null;
          reject(signal?.reason);
        };
        if (signal?.aborted) {
          aborted();
          return;
        }
        const settle = (/** @type {{ data?: any, error?: Error }} */ { data, error }) => {
          waiting = null;
          signal?.removeEventListener('abort', aborted);
          if (error) reject(error);
          else resolve(data);
        };
        const ready = answers.shift();
        if (ready) {
          settle(ready);
          return;
        }
        signal?.addEventListener('abort', aborted, { once: true });
        waiting = settle;
      });
    try {
      worker.postMessage({
        type: 'start',
        bytes: await fetchModule(),
        sampleRate: PROJECT_RATE,
        edge: mix.edgeFade ?? 0,
        first,
        length,
        ...plan
      });
      await answer();
    } catch (error) {
      worker.terminate();
      throw error;
    }
    return { worker, answer };
  }

  /**
   * What the export worker plays: each clip of the range as a voice on its file (a render made
   * first where it is missing), the files, and rings for the most clips at once. With `clip`,
   * that clip alone, heard even when muted, and tapped.
   * @param {Mix} mix
   * @param {number} start - seconds
   * @param {number} end
   * @param {string | null} [clip]
   */
  async #exportPlan(mix, start, end, clip = null) {
    const ids = Object.keys(mix.clips).sort();
    /** @type {Map<string, { index: number, uuid: string, id: string, channels: number, frames: number }>} */
    const sources = new Map();
    /** @type {import('./module').MixerRecord[]} */
    const records = [];
    // The buses, Master at 0 and the others in their processing order; their effects written
    // into the worker's memory by the worker
    const buses = mix.buses ?? {};
    const order = (mix.busOrder ?? Object.keys(buses)).filter(id => id !== MASTER);
    const busSlots = new Map([
      [MASTER, 0],
      ...order.map((id, i) => /** @type {[string, number]} */ ([id, i + 1]))
    ]);
    const slotOf = (/** @type {string} */ id) => busSlots.get(id) ?? 0;
    /** @type {Array<{ slot: number, data: Float64Array }>} */
    const chains = [];
    for (const [id, bus] of Object.entries(buses)) {
      const slot = slotOf(id);
      const rank = id === MASTER ? MAX_BUSES : order.indexOf(id);
      const output = bus.output === null ? null : slotOf(bus.output);
      records.push(
        busPlaceRecord(slot, { output, rank, heard: bus.heard }),
        busMixRecord(slot, bus),
        ...sendRecords(
          new Map(),
          bus.sends,
          (send, values) => busSendRecord(slot, send, values),
          slotOf
        )
      );
      const insertSlots = new Map(bus.inserts.map((insert, i) => [insert.id, i]));
      chains.push({
        slot,
        data: chainData(bus.inserts, insertId => /** @type {number} */ (insertSlots.get(insertId)))
      });
    }
    /** @type {Array<[number, number]>} */
    const spans = [];
    /** @type {Array<{ slot: number, data: Float64Array, count: number }>} */
    const lanes = [];
    let tap = -1;
    for (const id of ids) {
      if (clip !== null && id !== clip) continue;
      const entryClip = clip === null ? mix.clips[id] : { ...mix.clips[id], muted: false };
      const { muted, start: at, duration } = entryClip;
      if (muted || at >= end || at + duration <= start) continue;
      const entry = {
        key: entryClip.source,
        source: mix.sources[entryClip.source],
        clip: entryClip
      };
      const found = await this.#fileOf(entry);
      const frames = this.#framesOf(entry, found.frames);
      if (!frames?.length) continue;
      let source = sources.get(found.id);
      if (!source) {
        const channels = sourceChannels({ numberOfChannels: found.channels });
        source = { ...found, channels, index: sources.size };
        sources.set(found.id, source);
      }
      const slot = spans.length;
      records.push(
        ...voiceRecords(slot, this.#placement(entryClip, frames, ids.indexOf(id), null)),
        ringSourceRecord(slot, source.index),
        voiceRouteRecord(slot, slotOf(entryClip.output ?? MASTER)),
        ...sendRecords(
          new Map(),
          entryClip.sends ?? [],
          (send, values) => voiceSendRecord(slot, send, values),
          slotOf
        )
      );
      // Written into the worker's memory by the worker
      const { data, count } = laneData(entryClip.automation ?? {}, PROJECT_RATE);
      if (count) lanes.push({ slot, data, count });
      if (id === clip) tap = slot;
      spans.push([at, at + duration]);
    }
    const { samples, priming, horizon, margin, chunk } = this.#rings;
    return {
      tap,
      records,
      lanes,
      chains,
      sources: [...sources.values()],
      rings: { samples, priming, horizon, margin, chunk, count: mostAtOnce(spans) + MORE_RINGS }
    };
  }

  /**
   * Play one clip alone, as it is heard (overrides included, no fades), from a time in it
   * @param {string} clipId
   * @param {{ from?: number, onEnded?: () => void }} [options]
   * @returns {Promise<{ from: number, currentTime: () => number, stop: () => void } | null>}
   */
  async audition(clipId, { from = 0, onEnded } = {}) {
    this.#stopAudition();
    const voice = this.#voices.get(clipId);
    if (!voice) return null;

    const token = ++this.#auditionToken;
    await this.#ensure();
    await this.#whenFound(voice);
    if (voice.twin) await this.#whenFound(voice.twin);
    await resume();
    if (token !== this.#auditionToken || this.#voices.get(clipId) !== voice || !voice.file) {
      return null;
    }

    const { sampleRate } = audioContext();
    const offset = from >= voice.file.length / sampleRate ? 0 : from;
    this.#audition = { clipId, onEnded };
    // A compared clip's two versions, in sync
    const twin = voice.twin?.file ? voice.twin.slot + 1 : 0;
    this.#send([
      record(
        RECORD.AUDITION_PLAY,
        voice.slot,
        [Math.round(START_LIMIT * sampleRate), twin],
        toFrames(offset, sampleRate)
      )
    ]);

    return {
      from: offset,
      currentTime: () => (this.#mixer?.link.status().auditionFrame ?? 0) / sampleRate,
      stop: () => {
        if (this.#audition?.clipId === clipId && token === this.#auditionToken)
          this.#stopAudition();
      }
    };
  }

  /**
   * What a clip plays, to draw it: its waveform (never PCM) and the state of its audio. The
   * waveform comes from the file's stored peaks; closer than they go, from that window of the
   * conformed file, read when asked for.
   * @param {string} clipId
   * @returns {{ waveform: WaveformSource, status: () => ClipStatus | null }}
   */
  source(clipId) {
    const voices = this.#voices;
    const loader = this.#loader;
    const rate = () => PROJECT_RATE;
    const empty = (/** @type {number} */ columns) =>
      new Float32Array(Math.max(1, Math.floor(columns)) * 2);
    return {
      waveform: {
        get duration() {
          const voice = voices.get(clipId);
          if (!voice) return 0;
          return voice.file
            ? voice.file.length / rate()
            : (voice.preview ?? voice.base).clip.duration;
        },
        async read({ start, end, columns }) {
          const file = voices.get(clipId)?.file;
          if (!file) return empty(columns);
          const from = file.offset / rate();
          const peaks = await loader.loadPeaks?.(file.id);
          if (peaks && canDrawAt(peaks, (end - start) / columns)) {
            return peaksToColumns(peaks, { columns, start: from + start, end: from + end });
          }
          const window = await loader.loadRegion?.(file.id, from + start, from + end);
          return window
            ? bufferToColumns(window, { columns, start: 0, end: end - start })
            : empty(columns);
        }
      },
      status: () => this.#status.clips[clipId] ?? null
    };
  }

  /**
   * A tap on what plays: a clip's or a bus's spectrum, loudness and dynamics (the mixer taps one
   * at a time besides Master; a bus after its effects), Master's loudness (what plays) and its
   * capture, Master's spectrum and reductions (its limiter's too), a media element's bands
   * @param {string | HTMLMediaElement} target - a clip's id, a bus's id ('master' too), or a
   *   media element
   * @param {'spectrum' | 'bands' | 'capture' | 'loudness' | 'reduction'} kind
   * @returns {any}
   */
  tap(target, kind) {
    if (typeof target !== 'string') {
      if (kind !== 'bands') throw new Error(`A media element has no ${kind} tap`);
      return mediaBands(target);
    }
    if (kind === 'loudness') return this.#loudness(target);
    if (kind === 'reduction') return this.#reduction(target);
    if (kind === 'capture') {
      if (target !== MASTER) throw new Error(`Only the master has a capture tap`);
      return this.#capture();
    }
    if (kind !== 'spectrum') throw new Error(`A clip or a bus has no ${kind} tap`);

    return {
      /** @param {number[]} frequencies */
      read: frequencies => {
        const tapped = this.#tapOf(target);
        const mixer = this.#mixer;
        const heard = this.#playing || this.#audition?.clipId === target;
        if (!tapped || !mixer || !heard) return null;
        if (!this.#tapNow(tapped)) return null;
        const spectrum = this.#spectra.get(target) ?? createSpectrum();
        this.#spectra.set(target, spectrum);
        return spectrum.read(mixer.link.voiceTap(FFT_SIZE), frequencies, audioContext().sampleRate);
      }
    };
  }

  /**
   * The loudness meter of Master (what plays) or of a clip or a bus (a clip's after its gain,
   * fades and effects, before its pan; a bus's after its effects; ADR 024), read at display
   * rate. The mixer taps one at a time: the spectrum's tap and this one move it, and its meter
   * starts again on what it moves to.
   * @param {string} target - 'master', a clip's id or a bus's
   * @returns {LoudnessTap}
   */
  #loudness(target) {
    const master = target === MASTER;
    return {
      read: () => {
        if (!master) {
          const tapped = this.#tapOf(target);
          if (!tapped) return null;
          // Tapped from now on, also when the mixer is still to start (the record waits for it)
          if (!this.#tapNow(tapped)) return null;
        }
        const mixer = this.#mixer;
        if (!mixer) return null;
        const { master: heard, voice: tapped } = mixer.link.meters();
        return loudnessOf(master ? heard : tapped, PROJECT_RATE);
      },
      reset: () => {
        const tapped = master ? null : this.#tapOf(target);
        if (!this.#mixer || (tapped && this.#tapped !== tapped.key)) return;
        this.#send([record(RECORD.METER, master ? METER.MASTER : METER.VOICE)]);
      }
    };
  }

  /**
   * What a clip's or a bus's dynamics take away (ADR 024), read at display rate: the most gain
   * each kind removed since the last read, dB (0 or below; 0 for one that is off or absent), and
   * Master's limiter's too for Master. The mixer taps one clip or bus at a time, for this, the
   * spectrum and the loudness alike.
   * @param {string} target - a clip's id, a bus's, or 'master'
   * @returns {ReductionTap}
   */
  #reduction(target) {
    let since = 0;
    return {
      read: () => {
        const tapped = this.#tapOf(target);
        if (!tapped) return null;
        if (!this.#tapNow(tapped)) {
          // What was written before is another one's
          since = this.#mixer?.link.reductions(Infinity).next ?? 0;
          return null;
        }
        const mixer = this.#mixer;
        if (!mixer) return null;
        const { most, next } = mixer.link.reductions(since);
        since = next;
        const [gate, compressor, deesser, limiter] = most.map(value => (value ? -value : 0));
        return target === MASTER
          ? { gate, compressor, deesser, limiter }
          : { gate, compressor, deesser };
      }
    };
  }

  /**
   * What the mixer taps for a clip (its voice that is heard: a compared clip's Before is its
   * twin) or a bus; null for neither
   * @param {string} target
   * @returns {{ key: string, slot: number, bus: boolean } | null}
   */
  #tapOf(target) {
    const bus = this.#buses.get(target);
    if (bus) return { key: `b${bus.slot}`, slot: bus.slot, bus: true };
    const voice = this.#voices.get(target);
    if (!voice) return null;
    const slot = this.#heardSlot(voice);
    return { key: `v${slot}`, slot, bus: false };
  }

  /**
   * Tap it: true when it already was, false when it is tapped from now
   * @param {{ key: string, slot: number, bus: boolean }} tapped
   */
  #tapNow({ key, slot, bus }) {
    if (this.#tapped === key) return true;
    this.#tapped = key;
    this.#send([tapRecord(slot, bus)]);
    return false;
  }

  /**
   * Each bus's levels after its fader since the last read (ADR 028), by its id: the largest
   * peak of each channel and the largest block RMS, linear. Reading takes them: one reader.
   * @returns {Record<string, { peakLeft: number, peakRight: number, rms: number }>}
   */
  levels() {
    const mixer = this.#mixer;
    if (!mixer) return {};
    const all = mixer.link.levels();
    return Object.fromEntries([...this.#buses].map(([id, { slot }]) => [id, all[slot]]));
  }

  /** Which clips' audio is ready, read-only */
  status = {
    get: () => this.#status,
    /**
     * @param {(status: EngineStatus) => void} listener
     * @returns {() => void}
     */
    subscribe: listener => {
      this.#listeners.add(listener);
      return () => this.#listeners.delete(listener);
    }
  };

  // --- Compare (ADR 017 §3) ---

  /**
   * The slot of a clip's voice that is heard: a compared clip's Before is its twin
   * @param {Voice} voice
   */
  #heardSlot(voice) {
    const compare = this.#compare;
    return compare?.voice === voice && compare.hearing === 'before'
      ? compare.twin.slot
      : voice.slot;
  }

  /**
   * A compared version's level for the mixer: heard or not, and its trim; none for a voice not
   * compared
   * @param {Voice} voice
   */
  #levelsOf(voice) {
    const compare = this.#compare;
    if (!compare || (voice !== compare.voice && voice !== compare.twin)) return [];
    const before = voice === compare.twin;
    return [
      levelRecord(voice.slot, {
        heard: compare.hearing === (before ? 'before' : 'after'),
        trim: before ? compare.trims.before : compare.trims.after
      })
    ];
  }

  /** The compare ends: the clip's voice heard as it was, its twin gone once it has faded out */
  #endCompare() {
    const compare = this.#compare;
    if (!compare) return;
    clearTimeout(compare.timer);
    compare.controller?.abort();
    this.#compare = null;
    const { voice, twin } = compare;
    voice.twin = null;
    this.#send([
      levelRecord(voice.slot, { heard: true, trim: 0 }),
      levelRecord(twin.slot, { heard: false, trim: 0 })
    ]);
    setTimeout(() => this.#dropTwin(twin), TWIN_GONE_AFTER);
    this.#showCompare();
  }

  /** @param {Voice} twin */
  #dropTwin(twin) {
    if (this.#tapped === `v${twin.slot}`) this.#tapped = null;
    const sequence = this.#send([record(RECORD.VOICE_REMOVE, twin.slot)]);
    this.#leaving.push({
      sequence,
      at: 0,
      slots: [twin.slot],
      source: null,
      blocks: lanesOf(twin)
    });
    if (twin.file) this.#release(twin.file.id, sequence);
    twin.file = null;
  }

  /**
   * Match loudness again: at once from what was measured, else once the draft stops changing.
   * Until a measure arrives, no version is turned down.
   */
  #matchLater() {
    const compare = this.#compare;
    if (!compare) return;
    clearTimeout(compare.timer);
    compare.controller?.abort();
    compare.controller = null;
    if (!compare.match) {
      this.#matched(compare, { state: 'off', down: null, db: 0, before: null, after: null });
      return;
    }
    const known = this.#versions(compare).map(entry => this.#known(entry));
    if (known.every(value => value !== undefined)) {
      this.#matched(compare, this.#offsetOf(/** @type {[number, number]} */ (known)));
      return;
    }
    this.#matched(compare, { state: 'pending', down: null, db: 0, before: null, after: null });
    compare.timer = setTimeout(() => this.#measureVersions(compare), MATCH_AFTER);
  }

  /** @param {Compare} compare */
  async #measureVersions(compare) {
    const controller = new AbortController();
    compare.controller = controller;
    try {
      const values = await Promise.all(
        this.#versions(compare).map(entry => this.#loudnessOfVersion(entry, controller.signal))
      );
      if (controller.signal.aborted || this.#compare !== compare) return;
      this.#matched(compare, this.#offsetOf(/** @type {[number, number]} */ (values)));
    } catch (error) {
      if (controller.signal.aborted || this.#compare !== compare) return;
      console.warn('[audio] Could not measure a compared clip:', error);
      this.#matched(compare, { state: 'failed', down: null, db: 0, before: null, after: null });
    }
  }

  /**
   * The compared clip's two versions: as committed, and with its draft
   * @param {Compare} compare
   * @returns {[ClipEntry, ClipEntry]}
   */
  #versions({ voice }) {
    return [voice.base, voice.preview ?? voice.base];
  }

  /**
   * The part of a version Match loudness measures: the loop's part of it while looping, else the
   * whole clip; the whole clip when that part is under 3 s. Seconds of the timeline.
   * @param {import('../../../project/mix').ClipMix} clip
   */
  #matchRange(clip) {
    const whole = { start: clip.start, end: clip.start + clip.duration };
    const loop = this.#loop;
    if (!loop) return whole;
    const start = Math.max(whole.start, loop.start);
    const end = Math.min(whole.end, loop.end);
    return end - start >= SHORTEST_MATCH ? { start, end } : whole;
  }

  /**
   * A version's integrated loudness already measured over its range, or undefined
   * @param {ClipEntry} entry
   */
  #known(entry) {
    const { start, end } = this.#matchRange(entry.clip);
    return this.#measured.get(entry.clip)?.get(`${start}:${end}`);
  }

  /**
   * A version's integrated loudness over its range, measured alone in the export's worker
   * (`measure()`), then kept
   * @param {ClipEntry} entry
   * @param {AbortSignal} signal
   */
  async #loudnessOfVersion(entry, signal) {
    const known = this.#known(entry);
    if (known !== undefined) return known;
    const { start, end } = this.#matchRange(entry.clip);
    const clipId = /** @type {Compare} */ (this.#compare).clipId;
    /** @type {Mix} */
    const alone = {
      version: 1,
      edgeFade: this.#edgeFade,
      sources: { [entry.key]: entry.source },
      clips: { [clipId]: entry.clip },
      buses: {},
      busOrder: []
    };
    const { integrated } = await this.measure(alone, { start, end, target: clipId, signal });
    const ranges = this.#measured.get(entry.clip) ?? new Map();
    ranges.set(`${start}:${end}`, integrated);
    this.#measured.set(entry.clip, ranges);
    return integrated;
  }

  /**
   * Which version to turn down, and by how much: the louder one by the difference, never the
   * quieter one up; nothing when either is silence for the meter's gate
   * @param {[number, number]} levels - LUFS: before, after
   * @returns {CompareLoudness}
   */
  #offsetOf([before, after]) {
    if (!(before > MATCH_FLOOR) || !(after > MATCH_FLOOR)) {
      return { state: 'silent', down: null, db: 0, before, after };
    }
    const difference = after - before;
    if (difference === 0) return { state: 'ready', down: null, db: 0, before, after };
    return {
      state: 'ready',
      down: difference > 0 ? 'after' : 'before',
      db: -Math.abs(difference),
      before,
      after
    };
  }

  /**
   * A new match: the louder version's trim follows it (ramped over 20 ms), and the status shows it
   * @param {Compare} compare
   * @param {CompareLoudness} loudness
   */
  #matched(compare, loudness) {
    compare.loudness = loudness;
    compare.trims = {
      before: loudness.down === 'before' ? loudness.db : 0,
      after: loudness.down === 'after' ? loudness.db : 0
    };
    this.#send([...this.#levelsOf(compare.twin), ...this.#levelsOf(compare.voice)]);
    this.#showCompare();
  }

  #showCompare() {
    const compare = this.#compare;
    /** @type {CompareStatus | null} */
    const shown = compare && {
      clipId: compare.clipId,
      hearing: compare.hearing,
      match: compare.match,
      loudness: compare.loudness
    };
    this.#setStatus({ ...this.#status, compare: shown });
  }

  // --- Voices ---

  /** @param {Voice} voice */
  #heard(voice) {
    return voice.preview ?? voice.base;
  }

  /**
   * Where a clip plays and how, for its records: its frames once its audio is found
   * @param {import('../../../project/mix').ClipMix} clip
   * @param {{ offset: number, length: number } | null} file
   * @param {number} order
   * @param {EqBand | null} solo
   */
  #placement(clip, file, order, solo) {
    const rate = PROJECT_RATE;
    return {
      start: clip.start,
      offset: file?.offset ?? 0,
      length: file ? file.length : toFrames(clip.duration, rate),
      duration: clip.duration,
      muted: clip.muted,
      order,
      gain: clip.gain,
      pan: clip.pan,
      fades: clip.fades,
      eq: eqOf(clip),
      solo,
      gate: insertOf(clip, 'gate'),
      compressor: insertOf(clip, 'compressor'),
      deesser: insertOf(clip, 'deesser'),
      automation: clip.automation ?? {}
    };
  }

  /**
   * @param {string} id
   * @param {ClipEntry} entry
   * @returns {Voice}
   */
  #add(id, entry) {
    const slot = this.#freeSlots.pop();
    if (slot === undefined) throw new Error('The mixer has no voice left');
    /** @type {Voice} */
    const voice = {
      id,
      slot,
      base: entry,
      preview: null,
      key: entry.key,
      file: null,
      solo: null,
      sentEq: null,
      sentSolo: null,
      sentDynamics: NO_DYNAMICS(),
      sentLanes: {},
      lanes: null,
      route: null,
      sentSends: null,
      sendSlots: new Map()
    };
    this.#voices.set(id, voice);
    this.#load(voice);
    return voice;
  }

  /** Every voice's place again: the order of the ids changed */
  #placeAll() {
    const order = [...this.#voices.keys()].sort();
    const records = [...this.#voices.values()].flatMap(voice => [
      ...this.#records(voice, order.indexOf(voice.id)),
      ...(voice.twin ? this.#records(voice.twin, order.indexOf(voice.id)) : [])
    ]);
    this.#send(records);
  }

  /**
   * A voice's records, its EQ, Listen and dynamics slots only when they changed (a new EQ
   * crossfades, a slot switching on or off too)
   * @param {Voice} voice
   * @param {number} order
   */
  #records(voice, order) {
    const { clip } = this.#heard(voice);
    const automation = clip.automation ?? {};
    const sentLanes = voice.sentLanes;
    const lanes = this.#writeLanes(voice);
    const all = voiceRecords(voice.slot, {
      ...this.#placement(clip, voice.file, order, voice.solo),
      lanes
    });
    const eq = eqOf(clip);
    // A lane on its switch sends the EQ's bands even while it is off
    const changedEq =
      eq !== voice.sentEq || Boolean(automation['eq.on']) !== Boolean(sentLanes['eq.on']);
    const changedSolo = voice.solo !== voice.sentSolo;
    // New lanes may switch a slot that is off on: its records go again
    /** @type {Set<number>} */
    const changedSlots = new Set(
      DYNAMICS_SLOTS.filter(
        slot => lanes || insertOf(clip, slot) !== voice.sentDynamics[slot]
      ).flatMap(slot => DYNAMICS_RECORDS[slot])
    );
    voice.sentEq = eq;
    voice.sentSolo = voice.solo;
    DYNAMICS_SLOTS.forEach(slot => (voice.sentDynamics[slot] = insertOf(clip, slot)));
    return [
      ...all.filter(item => {
        if (item.type === RECORD.VOICE_EQ || item.type === RECORD.VOICE_BAND) return changedEq;
        if (item.type === RECORD.VOICE_LISTEN) return changedSolo;
        if (DYNAMICS_TYPES.has(item.type)) return changedSlots.has(item.type);
        return true;
      }),
      ...this.#routeRecords(voice, clip)
    ];
  }

  /**
   * Where a voice goes (ADR 028), when that changed: its bus, and its sends
   * @param {Voice} voice
   * @param {import('../../../project/mix').ClipMix} clip
   */
  #routeRecords(voice, clip) {
    /** @type {import('./module').MixerRecord[]} */
    const records = [];
    const output = this.#busSlot(clip.output ?? MASTER);
    if (voice.route !== output) {
      records.push(voiceRouteRecord(voice.slot, output));
      voice.route = output;
    }
    const sends = clip.sends ?? [];
    if (voice.sentSends !== sends) {
      records.push(
        ...sendRecords(
          voice.sendSlots,
          sends,
          (send, values) => voiceSendRecord(voice.slot, send, values),
          id => this.#busSlot(id)
        )
      );
      voice.sentSends = sends;
    }
    return records;
  }

  /** A bus's slot in the mixer: Master's for one it does not know @param {string} id */
  #busSlot(id) {
    return this.#buses.get(id)?.slot ?? 0;
  }

  /**
   * Follow the mix's buses (ADR 028): new ones placed, changed ones updated, gone ones faded out
   * (their slots free once the mixer has let them go)
   * @param {Mix} mix
   */
  #setBuses(mix) {
    const buses = mix.buses ?? {};
    const order = mix.busOrder ?? Object.keys(buses);
    /** @type {import('./module').MixerRecord[]} */
    const records = [];
    for (const [id, state] of this.#buses) {
      if (buses[id] || id === MASTER) continue;
      this.#buses.delete(id);
      records.push(busRemoveRecord(state.slot));
      this.#busesGone.push(state.slot);
      if (this.#tapped === `b${state.slot}`) this.#tapped = null;
    }
    for (const id of Object.keys(buses)) {
      if (this.#buses.has(id)) continue;
      const slot = id === MASTER ? 0 : this.#freeBusSlots.pop();
      if (slot === undefined) throw new Error('The mixer has no bus left');
      this.#buses.set(id, {
        slot,
        sent: null,
        rank: -1,
        sentInserts: null,
        inserts: new Map(),
        sends: new Map()
      });
    }
    for (const [id, bus] of Object.entries(buses)) {
      const rank = id === MASTER ? MAX_BUSES : order.indexOf(id);
      records.push(...this.#busRecords(/** @type {BusState} */ (this.#buses.get(id)), bus, rank));
    }
    if (records.length) this.#send(records);
  }

  /**
   * A bus's records, those that changed: its place, its fader, its effects, its sends
   * @param {BusState} state
   * @param {import('../../../project/mix').BusMix} bus
   * @param {number} rank
   */
  #busRecords(state, bus, rank) {
    const was = state.sent;
    /** @type {import('./module').MixerRecord[]} */
    const records = [];
    if (!was || was.output !== bus.output || was.heard !== bus.heard || state.rank !== rank) {
      const output = bus.output === null ? null : this.#busSlot(bus.output);
      records.push(busPlaceRecord(state.slot, { output, rank, heard: bus.heard }));
    }
    if (!was || was.gain !== bus.gain || was.pan !== bus.pan || was.muted !== bus.muted) {
      records.push(busMixRecord(state.slot, bus));
    }
    if (state.sentInserts !== bus.inserts) {
      const chain = this.#writeChain(state, bus.inserts);
      if (chain) records.push(busChainRecord(state.slot, chain));
    }
    if (!was || was.sends !== bus.sends) {
      records.push(
        ...sendRecords(
          state.sends,
          bus.sends,
          (send, values) => busSendRecord(state.slot, send, values),
          id => this.#busSlot(id)
        )
      );
    }
    state.sent = bus;
    state.rank = rank;
    return records;
  }

  /**
   * A bus's effects written into the mixer's memory, each on a slot it keeps while it stays (a
   * new one on a slot none had last time, when there is one); freed once the mixer has read
   * them. None before the mixer starts: #start sends them.
   * @param {BusState} state
   * @param {import('../../../project/mix').BusMix['inserts']} inserts
   * @returns {{ address: number, doubles: number } | null}
   */
  #writeChain(state, inserts) {
    const mixer = this.#mixer;
    if (!mixer || this.#outgrown) return null;
    const ids = new Set(inserts.map(insert => insert.id));
    const before = new Set(state.inserts.values());
    for (const id of state.inserts.keys()) if (!ids.has(id)) state.inserts.delete(id);
    const used = new Set(state.inserts.values());
    const slots = Array.from({ length: MAX_BUS_INSERTS }, (_, i) => i);
    for (const { id } of inserts) {
      if (state.inserts.has(id)) continue;
      const slot =
        slots.find(each => !used.has(each) && !before.has(each)) ??
        slots.find(each => !used.has(each)) ??
        0;
      state.inserts.set(id, slot);
      used.add(slot);
    }
    const data = chainData(inserts, id => /** @type {number} */ (state.inserts.get(id)));
    const address = mixer.heap.alloc(data.byteLength);
    if (address === null) {
      this.#outgrown = true;
      if (!this.#playing) this.#rebuild();
      return null;
    }
    new Float64Array(mixer.memory.buffer, address, data.length).set(data);
    this.#blocksGone.push(address);
    state.sentInserts = inserts;
    return { address, doubles: data.length };
  }

  /**
   * The voice's lanes, when they changed: written into the mixer's memory, where it reads them
   * from the group that sends them (the old ones are freed once it has applied that group).
   * Before the mixer starts, none: #start sends them.
   * @param {Voice} voice
   * @returns {{ address: number, count: number } | null}
   */
  #writeLanes(voice) {
    const mixer = this.#mixer;
    const automation = this.#heard(voice).clip.automation ?? {};
    if (!mixer || this.#outgrown || sameLanes(automation, voice.sentLanes)) return null;
    const { data, count } = laneData(automation, PROJECT_RATE);
    const address = count ? mixer.heap.alloc(data.byteLength) : 0;
    if (address === null) {
      // Sent again once the mixer is rebuilt with more memory
      this.#outgrown = true;
      if (!this.#playing) this.#rebuild();
      return null;
    }
    if (count) new Float64Array(mixer.memory.buffer, address, data.length).set(data);
    if (voice.lanes !== null) this.#blocksGone.push(voice.lanes);
    voice.lanes = count ? address : null;
    voice.sentLanes = automation;
    return { address, count };
  }

  /** @param {Voice} voice */
  #order(voice) {
    return [...this.#voices.keys()].sort().indexOf((voice.of ?? voice).id);
  }

  /**
   * The voice still plays for the mix: a clip's, or the twin of a clip still compared
   * @param {Voice} voice
   */
  #alive(voice) {
    if (voice.of) return voice.of.twin === voice && this.#alive(voice.of);
    return this.#voices.get(voice.id) === voice;
  }

  /** @param {Voice} voice */
  #update(voice) {
    const entry = this.#heard(voice);
    if (entry.key !== voice.key) {
      // Another source: silent (after the mixer's fade) until its file is found, or rendered
      voice.key = entry.key;
      this.#detach(voice);
      this.#load(voice);
    }
    // The same source may play other frames of its file: a trim, a region moved
    const frames = voice.file && this.#framesOf(entry, this.#sources.get(voice.file.id)?.frames);
    if (voice.file && frames) Object.assign(voice.file, frames);
    this.#send(this.#records(voice, this.#order(voice)));
  }

  /**
   * The frames of its file a clip plays: its region of a library audio, whole frames from the
   * region's start; a render whole
   * @param {ClipEntry} entry
   * @param {number | undefined} fileFrames
   */
  #framesOf({ source, clip }, fileFrames) {
    if (fileFrames === undefined) return null;
    if (source.stretch !== 1 || source.pitch) return { offset: 0, length: fileFrames };
    const rate = PROJECT_RATE;
    const region = regionOf(source, clip);
    const offset = Math.round(region.start * rate);
    return {
      offset,
      length: Math.max(0, Math.min(Math.round(region.end * rate), fileFrames) - offset)
    };
  }

  /**
   * The file a clip plays: the library audio itself, or its render at the clip's stretch and
   * pitch, made (from the region read alone) and stored when it is not there
   * @param {ClipEntry} entry
   */
  async #fileOf({ source, clip }) {
    const loader = this.#loader;
    if (!loader.describe) throw new Error('This loader has no conformed files');
    if (source.stretch === 1 && !source.pitch) {
      const found = await loader.describe(source.audioId);
      if (!found) throw AudioError.missing(source.audioId);
      return found;
    }

    const region = regionOf(source, clip);
    const id = renderId({
      audioId: source.audioId,
      ...region,
      stretch: source.stretch,
      pitch: source.pitch
    });
    const stored = await loader.describe(id);
    if (stored) return stored;
    if (!this.#rendering.has(id)) {
      const rendering = (async () => {
        const audio = await loader.loadRegion?.(source.audioId, region.start, region.end);
        if (!audio) throw AudioError.missing(source.audioId);
        const { buffer } = await AudioProcessor.stretch(audio, source.stretch, source.pitch);
        await loader.saveRender?.(id, buffer);
      })().finally(() => this.#rendering.delete(id));
      this.#rendering.set(id, rendering);
    }
    await this.#rendering.get(id);
    const made = await loader.describe(id);
    if (!made) throw new Error('The render could not be stored on this device');
    return made;
  }

  /**
   * Find a voice's audio, then give it to the mixer as frames of a source
   * @param {Voice} voice
   */
  #load(voice) {
    const entry = this.#heard(voice);
    const loading = this.#fileOf(entry).then(found => {
      // Superseded: another source was asked for meanwhile, or the voice is gone
      if (!this.#alive(voice) || voice.key !== entry.key) return null;
      const frames = this.#framesOf(this.#heard(voice), found.frames);
      if (!frames) return null;
      voice.file = { id: found.id, index: this.#retain(found), ...frames };
      this.#send([
        ...this.#levelsOf(voice),
        ...this.#records(voice, this.#order(voice)),
        ringSourceRecord(voice.slot, voice.file.index)
      ]);
      return true;
    });
    // A twin's audio is its clip's as committed: the clip's state is its own voice's
    if (!voice.of) {
      this.#follow(voice, loading);
      return;
    }
    loading.catch(error => {
      if (!this.#alive(voice)) return;
      console.warn('[audio] Could not load a compared clip:', error);
      this.#send([ringSourceRecord(voice.slot, null, true)]);
    });
  }

  /**
   * The voice's audio goes: the mixer fades it out and stops reading it
   * @param {Voice} voice
   */
  #detach(voice) {
    if (!voice.file) return;
    const { id } = voice.file;
    voice.file = null;
    this.#release(id, this.#send([ringSourceRecord(voice.slot, null)]));
  }

  /**
   * A file some voice plays: its source index, known to the mixer and the reader
   * @param {{ uuid: string, id: string, channels: number, frames: number }} file
   */
  #retain({ uuid, id, channels, frames }) {
    const known = this.#sources.get(id);
    if (known) {
      known.refs++;
      return known.index;
    }
    const index = this.#freeSources.pop() ?? this.#nextSource++;
    const source = {
      index,
      refs: 1,
      uuid,
      channels: sourceChannels({ numberOfChannels: channels }),
      frames
    };
    this.#sources.set(id, source);
    this.#tellReader(id, source);
    this.#send([sourceInfoRecord(index, source.channels, frames)]);
    return index;
  }

  /**
   * One voice less plays a file; with none, it is forgotten once the mixer let it go
   * @param {string} id
   * @param {number} sequence - of the group that took it from its voice
   */
  #release(id, sequence) {
    const source = this.#sources.get(id);
    if (!source || --source.refs > 0) return;
    this.#leaving.push({ sequence, at: performance.now() + FORGET_AFTER, slots: [], source: id });
    this.#startPolling();
  }

  /**
   * @param {string} id
   * @param {{ index: number, uuid: string, channels: number }} source
   */
  #tellReader(id, { index, uuid, channels }) {
    if (this.#readMethod) this.#reader?.postMessage({ type: 'source', index, uuid, id, channels });
  }

  /** @param {Voice} voice */
  async #whenFound(voice) {
    for (let tries = 0; tries < 150; tries++) {
      const state = voice.of ? null : this.#status.clips[voice.id]?.state;
      if (voice.file || state === 'error' || !this.#alive(voice)) return;
      await new Promise(resolve => setTimeout(resolve, POLL));
    }
  }

  /** @param {string} id */
  #remove(id) {
    const voice = this.#voices.get(id);
    if (!voice) return;
    if (this.#audition?.clipId === id) this.#stopAudition();
    if (this.#compare?.voice === voice) this.#endCompare();
    this.#voices.delete(id);
    const sequence = this.#send([record(RECORD.VOICE_REMOVE, voice.slot)]);
    this.#leaving.push({
      sequence,
      at: 0,
      slots: [voice.slot],
      source: null,
      blocks: lanesOf(voice)
    });
    if (voice.file) this.#release(voice.file.id, sequence);
    const { [id]: _gone, ...clips } = this.#status.clips;
    this.#setStatus({ ...this.#status, clips });
  }

  /**
   * Report a voice's audio loading, then ready or failed; null: superseded
   * @param {Voice} voice
   * @param {Promise<unknown>} loading
   */
  #follow(voice, loading) {
    const { id } = voice;
    const version = this.#status.clips[id]?.version ?? 0;
    this.#setClip(id, { state: 'loading', version });
    loading
      .then(result => {
        if (result === null || this.#voices.get(id) !== voice) return;
        const current = this.#status.clips[id]?.version ?? 0;
        this.#setClip(id, { state: 'ready', version: current + 1 });
      })
      .catch(error => this.#failed(voice, error));
  }

  /**
   * @param {Voice} voice
   * @param {unknown} error
   */
  #failed(voice, error) {
    const { id } = voice;
    if (this.#voices.get(id) !== voice) return;
    console.warn('[audio] Could not load a clip:', error);
    // Nothing will come: a play starts without waiting for it
    this.#send([ringSourceRecord(voice.slot, null, true)]);
    this.#setClip(id, {
      state: 'error',
      version: this.#status.clips[id]?.version ?? 0,
      error: error instanceof Error ? error.message : String(error)
    });
  }

  #stopAudition() {
    this.#auditionToken++;
    if (!this.#audition) return;
    this.#audition = null;
    this.#send([record(RECORD.AUDITION_STOP)]);
  }

  // --- The mixer ---

  /**
   * A group to the mixer: its sequence, or 0 while the mixer starts (sent once it has)
   * @param {import('./module').MixerRecord[]} records
   */
  #send(records) {
    if (!this.#mixer) {
      this.#early.push(records);
      this.#ensure().catch(() => {});
      return 0;
    }
    this.#lastSequence = this.#mixer.link.send(records);
    if (this.#blocksGone.length || this.#busesGone.length) {
      this.#leaving.push({
        sequence: this.#lastSequence,
        at: this.#busesGone.length ? performance.now() + BUS_GONE_AFTER : 0,
        slots: [],
        source: null,
        blocks: this.#blocksGone,
        buses: this.#busesGone
      });
      this.#blocksGone = [];
      this.#busesGone = [];
    }
    this.#startPolling();
    return this.#lastSequence;
  }

  /** The mixer, started once: the module on the audio thread, its memory shared with this one */
  #ensure() {
    this.#starting ??= this.#start(FIRST_MEMORY, FIRST_RINGS).catch(error => {
      console.error('[audio] The mixer did not start:', error);
      throw error;
    });
    return this.#starting;
  }

  /**
   * @param {number} maxBytes
   * @param {number} rings - in its pool to begin with
   */
  async #start(maxBytes, rings) {
    if (!globalThis.crossOriginIsolated) {
      throw new Error('The mixer needs a cross-origin isolated page (COOP and COEP)');
    }
    const context = audioContext();
    const bytes = await fetchModule();
    await context.audioWorklet.addModule(WORKLET_URL);
    const memory = createMemory(maxBytes);
    const node = new AudioWorkletNode(context, 'studio-mixer', {
      numberOfInputs: 0,
      outputChannelCount: [2],
      processorOptions: { bytes, memory, sampleRate: context.sampleRate }
    });
    /** @type {{ layout?: import('./module').MixerLayout, error?: string, stale?: boolean }} */
    const reply = await new Promise(resolve => (node.port.onmessage = ({ data }) => resolve(data)));
    if (!reply.layout) {
      if (reply.stale) reloadStaleFiles();
      throw new Error(`The mixer did not start: ${reply.error}`);
    }
    const { layout } = reply;
    const link = new MixerLink(memory, layout);
    const heap = new Heap(memory, layout.heap);
    const { samples, priming, horizon, margin, lowWater, chunk, method } = this.#rings;
    const pool = heap.alloc(rings * samples * 4);
    if (pool === null) throw new Error('The mixer has no memory for its rings');

    // The reader, on this memory: it fills the rings the mixer asks for
    this.#readMethod = null;
    this.#reader ??= this.#createReader();
    const reader = this.#reader;
    this.#readMethod = await new Promise(resolve => {
      const started = (/** @type {MessageEvent} */ { data }) => {
        if (data.type !== 'started') return;
        reader.removeEventListener('message', started);
        resolve(data.method);
      };
      reader.addEventListener('message', started);
      reader.postMessage({ type: 'start', memory, rings: layout.rings, lowWater, chunk, method });
    });
    this.#sources.forEach((source, id) => this.#tellReader(id, source));

    node.connect(context.destination);
    this.#mixer = { node, memory, maxBytes: Math.min(maxBytes, 4 * 2 ** 30), link, heap };
    link.send([
      record(RECORD.EDGE, -1, [this.#edgeFade]),
      paramsRecord({ priming, horizon, margin }),
      poolRecord(pool, rings, samples),
      ...[...this.#sources.values()].map(source =>
        sourceInfoRecord(source.index, source.channels, source.frames)
      ),
      this.#loopRecord()
    ]);
    const early = this.#early;
    this.#early = [];
    early.forEach(group => this.#send(group));
    // The buses' effects and the voices' lanes, placed before the mixer had a memory to write
    // them in
    if (this.#mix) this.#setBuses(this.#mix);
    this.#voices.forEach(voice =>
      (voice.twin ? [voice, voice.twin] : [voice]).forEach(each => {
        const lanes = this.#writeLanes(each);
        if (lanes) this.#send([lanesRecord(each.slot, lanes)]);
      })
    );
  }

  #createReader() {
    const reader = new Worker(new URL('./reader.worker.js', import.meta.url), { type: 'module' });
    reader.addEventListener('message', ({ data }) => {
      if (data.type !== 'failed') return;
      // A file that cannot be read: its clips say so
      const id = [...this.#sources].find(([, source]) => source.index === data.index)?.[0];
      this.#voices.forEach(voice => {
        if (voice.file?.id === id) this.#failed(voice, new Error(data.message));
      });
    });
    return reader;
  }

  /**
   * More rings for the pool, when the mixer wanted some it did not have. A shared memory cannot
   * grow past its maximum: then the mixer is rebuilt with more, once stopped.
   * @param {number} wanted
   */
  #addRings(wanted) {
    const mixer = this.#mixer;
    if (!mixer || this.#outgrown) return;
    const count = Math.max(wanted, MORE_RINGS);
    const address = mixer.heap.alloc(count * this.#rings.samples * 4);
    if (address === null) {
      this.#outgrown = true;
      if (!this.#playing) this.#rebuild();
      return;
    }
    this.#send([poolRecord(address, count, this.#rings.samples)]);
  }

  /** A new mixer with room for the rings this one has and wanted, and half more */
  async #rebuild() {
    const old = this.#mixer;
    if (!old) return;
    this.#outgrown = false;
    const { rings, ringsWanted } = old.link.status();
    const count = rings + Math.max(ringsWanted, MORE_RINGS);
    this.#mixer = null;
    old.node.disconnect();
    this.#audition = null;
    this.#tapped = null;
    this.#leaving = this.#leaving.filter(({ source }) => source);
    this.#blocksGone = [];
    this.#busesGone = [];
    const playing = [...this.#voices.values()].flatMap(voice =>
      voice.twin ? [voice, voice.twin] : [voice]
    );
    this.#freeSlots = Array.from({ length: 1024 }, (_, i) => 1023 - i).filter(
      slot => !playing.some(voice => voice.slot === slot)
    );
    // Buses removed and still fading in the old mixer are gone from the new one
    const buses = new Set([...this.#buses.values()].map(state => state.slot));
    this.#freeBusSlots = Array.from({ length: MAX_BUSES - 1 }, (_, i) => MAX_BUSES - 1 - i).filter(
      slot => !buses.has(slot)
    );
    playing.forEach(voice => {
      voice.sentEq = null;
      voice.sentSolo = null;
      voice.sentDynamics = NO_DYNAMICS();
      voice.sentLanes = {};
      voice.lanes = null;
      voice.route = null;
      voice.sentSends = null;
      voice.sendSlots.clear();
    });
    // The new mixer has Master alone: every bus is placed again
    this.#buses.forEach(state => {
      state.sent = null;
      state.rank = -1;
      state.sentInserts = null;
      state.inserts.clear();
      state.sends.clear();
    });
    this.#starting = this.#start(
      Math.ceil(count * this.#rings.samples * 4 * 1.5) + FIRST_MEMORY / 4,
      count
    );
    await this.#starting;
    const compare = this.#compare;
    if (compare) this.#send([...this.#levelsOf(compare.twin), ...this.#levelsOf(compare.voice)]);
    this.#placeAll();
    playing.forEach(voice => {
      if (voice.file) this.#send([ringSourceRecord(voice.slot, voice.file.index)]);
      else if (this.#status.clips[voice.id]?.state === 'error')
        this.#send([ringSourceRecord(voice.slot, null, true)]);
    });
    if (!this.#playing)
      this.#send([record(RECORD.PAUSE, -1, [], toFrames(this.#position, PROJECT_RATE))]);
  }

  #startPolling() {
    if (this.#poll) return;
    this.#poll = setInterval(() => this.#check(), POLL);
  }

  /**
   * Free what the mixer let go, give it the rings it wanted, end an audition that ended, report
   * what was silent or starved
   */
  #check() {
    const mixer = this.#mixer;
    if (!mixer) return;
    const status = mixer.link.status();
    const now = performance.now();
    this.#leaving = this.#leaving.filter(
      ({ sequence, at, slots, source, blocks = [], buses = [] }) => {
        if (status.applied < sequence || now < at) return true;
        slots.forEach(slot => this.#freeSlots.push(slot));
        blocks.forEach(address => mixer.heap.free(address));
        buses.forEach(slot => this.#freeBusSlots.push(slot));
        const gone = source ? this.#sources.get(source) : null;
        // Unless a voice took the file again meanwhile
        if (source && gone && gone.refs <= 0) {
          this.#sources.delete(source);
          this.#freeSources.push(gone.index);
          this.#reader?.postMessage({ type: 'forget', index: gone.index });
          this.#send([sourceInfoRecord(gone.index, 0, 0)]);
        }
        return false;
      }
    );
    if (status.ringsWanted > 0) this.#addRings(status.ringsWanted);
    if (this.#audition && status.audition === AUDITION.ENDED) {
      const { onEnded } = this.#audition;
      this.#audition = null;
      onEnded?.();
    }
    if (status.latency !== (this.#status.latency ?? 0)) {
      this.#setStatus({ ...this.#status, latency: status.latency });
    }
    const { silenced, starved } = this.#status.playback;
    if (status.silenced !== (silenced ?? 0) || status.underruns !== (starved ?? 0)) {
      this.#setStatus({
        ...this.#status,
        playback: { ...this.#status.playback, silenced: status.silenced, starved: status.underruns }
      });
    }
    const idle =
      !this.#playing &&
      !this.#audition &&
      !this.#leaving.length &&
      status.applied >= this.#lastSequence &&
      status.ringsWanted === 0;
    if (idle) {
      clearInterval(this.#poll);
      this.#poll = undefined;
    }
  }

  /**
   * Test hook: the mixer rebuilt with more memory, as when what it holds no longer fits (it is,
   * once stopped); resolves when the new one has everything again
   */
  async outgrow() {
    if (this.#playing) throw new Error('The mixer is rebuilt only while stopped');
    await this.#rebuild();
  }

  /**
   * Test hook: the reader reads nothing for this long, as a disk that stalls
   * @param {number} ms
   */
  stallReader(ms) {
    this.#reader?.postMessage({ type: 'stall', ms });
  }

  /**
   * For tests and measures: the mixer's memory and where its rings are, to read their headers
   * (rings.js); null before it runs
   */
  ringMemory() {
    return this.#mixer && { memory: this.#mixer.memory, rings: this.#mixer.link.layout.rings };
  }

  /** How the mixer stands: its pool, what it wanted, how the reader reads; null before it runs */
  ringStatus() {
    if (!this.#mixer) return null;
    const { rings, ringsFree, ringsWanted, underruns } = this.#mixer.link.status();
    return {
      rings,
      ringsFree,
      ringsWanted,
      starvedFrames: underruns,
      ringBytes: this.#rings.samples * 4,
      memoryBytes: this.#mixer.memory.buffer.byteLength,
      method: this.#readMethod
    };
  }

  /** What reaches the speakers, from the master's tap */
  #capture() {
    /** @type {Recording['blocks']} */
    const blocks = [];
    // The play under way when it stopped: its last block's mapping
    let offset = 0;
    let from = 0;
    let lost = 0;
    /** @type {ReturnType<typeof setInterval> | undefined} */
    let timer;
    const take = () => {
      const link = this.#mixer?.link;
      if (!link) return;
      const to = link.masterWritten();
      // The ring holds the last MASTER_TAP_FRAMES: older ones are written over, not to be read
      if (to - from > MASTER_TAP_FRAMES) {
        lost += to - from - MASTER_TAP_FRAMES;
        from = to - MASTER_TAP_FRAMES;
      }
      const taken = link.masterBlocks(from, to);
      lost += to - from - taken.length * BLOCK;
      taken.forEach(item => {
        const { frame, channels, timeline, split, after } = item;
        blocks.push({ frame, channels, timeline, split, after });
        if (timeline !== null) offset = (split < BLOCK ? after - split : timeline) - frame;
      });
      from = to;
    };

    return {
      start: async () => {
        await this.#ensure();
        await resume();
        from = this.#mixer?.link.masterWritten() ?? 0;
        timer = setInterval(take, 50);
      },
      stop: async () => {
        clearInterval(timer);
        take();
        if (lost) throw new Error(`The capture fell behind the mixer: ${lost} frames lost`);
        return {
          blocks,
          timelineFrame: (blocks[0]?.frame ?? 0) + offset,
          outputTimestamp: audioContext().getOutputTimestamp()
        };
      }
    };
  }

  /** While it plays, compare the audio clock with the wall clock each second */
  #watchLoad() {
    clearInterval(this.#loadCheck);
    const context = audioContext();
    let audio = context.currentTime;
    let wall = performance.now();
    let behindMs = 0;
    this.#setStatus({
      ...this.#status,
      playback: { ...this.#status.playback, overloaded: false, behindMs }
    });
    this.#loadCheck = setInterval(() => {
      const audioNow = context.currentTime;
      const wallNow = performance.now();
      const audioSeconds = audioNow - audio;
      const wallSeconds = (wallNow - wall) / 1000;
      behindMs += Math.max(0, wallSeconds - audioSeconds) * 1000;
      audio = audioNow;
      wall = wallNow;
      this.#setStatus({
        ...this.#status,
        playback: {
          ...this.#status.playback,
          overloaded: wallSeconds > audioSeconds * LATE,
          behindMs
        }
      });
    }, LOAD_CHECK);
  }

  /**
   * @param {string} id
   * @param {ClipStatus} status
   */
  #setClip(id, status) {
    this.#setStatus({ ...this.#status, clips: { ...this.#status.clips, [id]: status } });
  }

  /** @param {EngineStatus} status */
  #setStatus(status) {
    this.#status = status;
    this.#listeners.forEach(listener => listener(status));
  }
}

/** A module built for another ABI was served (a stale cache): the app reloads its files, once */
function reloadStaleFiles() {
  try {
    if (sessionStorage.getItem('studio.mixer.reloaded')) return;
    sessionStorage.setItem('studio.mixer.reloaded', '1');
  } catch {
    return;
  }
  const registration = navigator.serviceWorker?.getRegistration();
  Promise.resolve(registration)
    .then(found => found?.update())
    .finally(() => location.reload());
}
