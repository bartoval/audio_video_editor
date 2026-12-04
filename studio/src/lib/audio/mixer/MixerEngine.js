// @ts-check

import { LABEL } from '../../../config/constants';
import { audioContext, resume } from '../engine/context';
import { eqOf, toFrames } from '../engine/graph';
import { loadClipAudio, regionOf } from '../engine/sources';
import { mediaBands } from '../engine/media';
import { bufferToColumns, canDrawAt, peaksToColumns } from '../peaks';
import {
  AUDITION,
  Heap,
  MASTER_TAP_FRAMES,
  MAX_MEMORY,
  MixerLink,
  OfflineMixer,
  RECORD,
  TRANSPORT,
  copySource,
  createMemory,
  listenRecord,
  record,
  sourceChannels,
  sourceRecord,
  voiceRecords
} from './module';
import { FFT_SIZE, createSpectrum } from './spectrum';
// Bundled with what it imports: as a plain file the build inlines it, and a worklet loaded from a
// data: URL cannot import ./module.js
import WORKLET_URL from './mixer-worklet.js?worker&url';

/**
 * @typedef {import('../../../project/mix').Mix} Mix
 * @typedef {import('../../../project/mix').ClipEntry} ClipEntry
 * @typedef {import('../../../project/eq').EqBand} EqBand
 * @typedef {import('../nodes/Buffer').AudioLoader} AudioLoader
 * @typedef {import('../nodes/Buffer').default} Buffer
 * @typedef {import('../engine/Engine').ClipStatus} ClipStatus
 * @typedef {import('../engine/Engine').EngineStatus} EngineStatus
 * @typedef {import('../engine/Engine').Recording} Recording
 * @typedef {import('../../../ui/waveform/Waveform').WaveformSource} WaveformSource
 */

/**
 * @typedef {Object} Voice
 * @property {string} id
 * @property {number} slot - its voice in the mixer
 * @property {ClipEntry} base - the clip as the mix has it
 * @property {ClipEntry | null} preview - laid over it, not in the project
 * @property {string} key - the source its audio was made for
 * @property {{ start: number, end: number }} region
 * @property {string} audioId
 * @property {Buffer} buffer
 * @property {AudioBuffer | null} audio - its audio, once read
 * @property {number | null} address - where its audio is in the mixer's memory
 * @property {EqBand | null} solo
 * @property {unknown} sentEq - the EQ the mixer has, to send only a change
 * @property {EqBand | null} sentSolo
 */

const MODULE_URL = new URL('./mixer.wasm', import.meta.url);

/** How long a play waits for the audio of its first second, s (ADR 016) */
const START_LIMIT = 2;
/** The mixer's memory to begin with; then the need plus half (ADR 016) */
const FIRST_MEMORY = 256 << 20;
/** How often the status, the audition and the frees are checked, ms */
const POLL = 20;
/** How often playback is checked against the wall clock, ms; a second over 1.05 s ran late */
const LOAD_CHECK = 1000;
const LATE = 1.05;
/** Regions closer than this are the same audio, s */
const SAME_REGION = 1e-9;

/** @type {Promise<ArrayBuffer> | null} */
let moduleBytes = null;
const fetchModule = () =>
  (moduleBytes ??= fetch(MODULE_URL).then(response => {
    if (!response.ok) throw new Error(`The mixer module did not load (${response.status})`);
    return response.arrayBuffer();
  }));

/**
 * The audio engine on the WASM mixer (ADR 016, stage 2a): ADR 015's interface, its sources still
 * decoded in memory and copied into the mixer's. Selected by a developer switch.
 */
export class MixerEngine {
  /** @type {AudioLoader} */
  #loader;
  /** @type {Map<string, Voice>} */
  #voices = new Map();
  /** @type {number[]} */
  #freeSlots = Array.from({ length: 1024 }, (_, i) => 1023 - i);
  /** Slots and memory the mixer may still read: freed once it applied the group after them */
  /** @type {Array<{ sequence: number, slots: number[], addresses: number[] }>} */
  #leaving = [];
  #edgeFade = 0;
  #playing = false;
  #position = 0;
  /** @type {{ node: AudioWorkletNode, memory: WebAssembly.Memory, maxBytes: number, link: MixerLink, heap: Heap } | null} */
  #mixer = null;
  /** @type {Promise<void> | null} */
  #starting = null;
  /** Groups sent before the mixer started */
  /** @type {Array<import('./module').MixerRecord[]>} */
  #early = [];
  /** @type {{ clipId: string, onEnded?: () => void } | null} */
  #audition = null;
  #auditionToken = 0;
  /** @type {string | null} */
  #tapped = null;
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
  /** A clip's audio did not fit the mixer's memory: it is rebuilt larger once stopped */
  #outgrown = false;

  /** @param {{ loader: AudioLoader }} options - where clips' audio is read */
  constructor({ loader }) {
    this.#loader = loader;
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
   * Play the timeline from a time: the mixer starts once the audio of the first second is there
   * (at most START_LIMIT later)
   * @param {number} [time] - timeline seconds
   */
  play(time = this.#position) {
    if (this.#playing) return;
    resume();
    this.#playing = true;
    this.#position = time;
    const { sampleRate } = audioContext();
    this.#send([
      record(RECORD.PLAY, -1, [Math.round(START_LIMIT * sampleRate)], toFrames(time, sampleRate))
    ]);
    this.#watchLoad();
    this.#startPolling();
  }

  /**
   * Stop the timeline (a 4 ms fade, in the mixer) and stand at a time
   * @param {number} time - timeline seconds
   */
  pause(time) {
    clearInterval(this.#loadCheck);
    this.#playing = false;
    this.#position = time;
    this.#send([record(RECORD.PAUSE, -1, [], toFrames(time, audioContext().sampleRate))]);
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
   * The timeline time being heard now: the frame at the speakers, through the mixer's published
   * playhead. Null while it does not play, and until its first frame is heard.
   * @returns {number | null} timeline seconds
   */
  heardTime() {
    if (!this.#playing || !this.#mixer) return null;
    const status = this.#mixer.link.status();
    if (status.transport !== TRANSPORT.PLAYING) return null;

    const context = audioContext();
    const { contextTime, performanceTime } = context.getOutputTimestamp();
    if (contextTime === undefined || performanceTime === undefined) return null;
    const heard = contextTime + (performance.now() - performanceTime) / 1000;
    const offset = status.timelineFrame - status.contextFrame;
    const time = heard + offset / context.sampleRate;

    return time < this.#position ? null : time;
  }

  /**
   * Render a mix offline through the module, exactly the range asked for: a tail still ringing
   * at its end fades out over the edge fade (ADR 016)
   * @param {Mix} mix
   * @param {{ start?: number, end: number, sampleRate?: number }} range - seconds
   * @returns {Promise<AudioBuffer>}
   */
  async renderOffline(mix, { start = 0, end, sampleRate = audioContext().sampleRate }) {
    const ids = Object.keys(mix.clips).sort();
    const clips = ids.filter(id => {
      const clip = mix.clips[id];
      return !clip.muted && clip.start < end && clip.start + clip.duration > start;
    });
    const buffers = clips.map(id =>
      loadClipAudio(mix.sources[mix.clips[id].source], mix.clips[id], this.#loader)
    );
    try {
      const audios = await Promise.all(buffers.map(buffer => buffer.get()));
      const need = audios.reduce((sum, audio) => sum + audio.length * 8, 0);
      const mixer = new OfflineMixer(await fetchModule(), {
        sampleRate,
        maxBytes: Math.ceil(need * 1.5) + (64 << 20)
      });
      const records = [record(RECORD.EDGE, -1, [mix.edgeFade ?? 0])];
      clips.forEach((id, index) => {
        const clip = mix.clips[id];
        const audio = audios[index];
        const address = copySource(mixer.heap, mixer.memory, audio);
        if (address === null) throw new Error('The export has no memory left for its audio');
        records.push(
          ...voiceRecords(index, this.#placement(clip, audio, ids.indexOf(id), null)),
          sourceRecord(index, address, sourceChannels(audio), audio.length, true)
        );
      });
      mixer.apply(records);

      const first = toFrames(start, sampleRate);
      const length = Math.max(1, toFrames(end, sampleRate) - first);
      const [left, right] = mixer.render(first, length);
      if (mixer.status().sounding > 0) this.#fadeEnd(mixer, left, right, sampleRate);

      const output = new AudioBuffer({ length, numberOfChannels: 2, sampleRate });
      output.copyToChannel(left, 0);
      output.copyToChannel(right, 1);
      return output;
    } finally {
      buffers.forEach(buffer => buffer.release());
    }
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
    await voice.buffer.get();
    await this.#ensure();
    await this.#whenUploaded(voice);
    await resume();
    if (token !== this.#auditionToken || this.#voices.get(clipId) !== voice || !voice.audio) {
      return null;
    }

    const { sampleRate } = audioContext();
    const offset = from >= voice.audio.duration ? 0 : from;
    this.#audition = { clipId, onEnded };
    this.#send([record(RECORD.AUDITION_PLAY, voice.slot, [], toFrames(offset, sampleRate))]);
    this.#startPolling();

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
   * What a clip plays, to draw it: its waveform (never PCM) and the state of its audio
   * @param {string} clipId
   * @returns {{ waveform: WaveformSource, status: () => ClipStatus | null }}
   */
  source(clipId) {
    const voices = this.#voices;
    return {
      waveform: {
        get duration() {
          return voices.get(clipId)?.buffer.duration ?? 0;
        },
        async read({ start, end, columns }) {
          const buffer = voices.get(clipId)?.buffer;
          if (!buffer) return new Float32Array(Math.max(1, Math.floor(columns)) * 2);
          const found = await buffer.getPeaks();
          if (found && canDrawAt(found.peaks, (end - start) / columns)) {
            const offset = Math.max(0, found.start);
            return peaksToColumns(found.peaks, {
              columns,
              start: offset + start,
              end: offset + end
            });
          }
          return bufferToColumns(await buffer.get(), { columns, start, end });
        }
      },
      status: () => this.#status.clips[clipId] ?? null
    };
  }

  /**
   * @param {string | HTMLMediaElement} target
   * @param {'spectrum' | 'bands' | 'capture'} kind
   * @returns {any}
   */
  tap(target, kind) {
    if (target === 'master') {
      if (kind !== 'capture') throw new Error(`The master has no ${kind} tap`);
      return this.#capture();
    }
    if (typeof target !== 'string') {
      if (kind !== 'bands') throw new Error(`A media element has no ${kind} tap`);
      return mediaBands(target);
    }
    if (kind !== 'spectrum') throw new Error(`A clip has no ${kind} tap`);

    return {
      /** @param {number[]} frequencies */
      read: frequencies => {
        const voice = this.#voices.get(target);
        const mixer = this.#mixer;
        const heard = this.#playing || this.#audition?.clipId === target;
        if (!voice || !mixer || !heard) return null;
        if (this.#tapped !== target) {
          this.#tapped = target;
          this.#send([record(RECORD.TAP, voice.slot)]);
          return null;
        }
        const spectrum = this.#spectra.get(target) ?? createSpectrum();
        this.#spectra.set(target, spectrum);
        return spectrum.read(mixer.link.voiceTap(FFT_SIZE), frequencies, audioContext().sampleRate);
      }
    };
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

  // --- Voices ---

  /** @param {Voice} voice */
  #heard(voice) {
    return voice.preview ?? voice.base;
  }

  /**
   * Where a clip plays and how, for its records: its audio's frames once it is read
   * @param {import('../../../project/mix').ClipMix} clip
   * @param {AudioBuffer | null} audio
   * @param {number} order
   * @param {EqBand | null} solo
   */
  #placement(clip, audio, order, solo) {
    const rate = audioContext().sampleRate;
    return {
      start: clip.start,
      offset: 0,
      length: audio ? audio.length : toFrames(clip.duration, rate),
      duration: clip.duration,
      muted: clip.muted,
      order,
      gain: clip.gain,
      pan: clip.pan,
      fades: clip.fades,
      eq: eqOf(clip),
      solo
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
      region: regionOf(entry.source, entry.clip),
      audioId: entry.source.audioId,
      buffer: loadClipAudio(entry.source, entry.clip, this.#loader),
      audio: null,
      address: null,
      solo: null,
      sentEq: null,
      sentSolo: null
    };
    this.#voices.set(id, voice);
    this.#load(voice);
    return voice;
  }

  /** Every voice's place again: the order of the ids changed */
  #placeAll() {
    const order = [...this.#voices.keys()].sort();
    const records = [...this.#voices.values()].flatMap(voice =>
      this.#records(voice, order.indexOf(voice.id))
    );
    this.#send(records);
  }

  /**
   * A voice's records, its EQ and Listen only when they changed (a new EQ crossfades)
   * @param {Voice} voice
   * @param {number} order
   */
  #records(voice, order) {
    const { clip } = this.#heard(voice);
    const all = voiceRecords(voice.slot, this.#placement(clip, voice.audio, order, voice.solo));
    const eq = eqOf(clip);
    const changedEq = eq !== voice.sentEq;
    const changedSolo = voice.solo !== voice.sentSolo;
    voice.sentEq = eq;
    voice.sentSolo = voice.solo;
    return all.filter(item => {
      if (item.type === RECORD.VOICE_EQ || item.type === RECORD.VOICE_BAND) return changedEq;
      if (item.type === RECORD.VOICE_LISTEN) return changedSolo;
      return true;
    });
  }

  /** @param {Voice} voice */
  #update(voice) {
    const entry = this.#heard(voice);
    if (entry.key !== voice.key) this.#changeSource(voice, entry);
    const order = [...this.#voices.keys()].sort().indexOf(voice.id);
    this.#send(this.#records(voice, order));
  }

  /**
   * Another source: the same region at another stretch or pitch is rendered from the region
   * already read; another region is read again. Silent until it is there.
   * @param {Voice} voice
   * @param {ClipEntry} entry
   */
  #changeSource(voice, entry) {
    const region = regionOf(entry.source, entry.clip);
    const sameRegion =
      entry.source.audioId === voice.audioId &&
      Math.abs(region.start - voice.region.start) < SAME_REGION &&
      Math.abs(region.end - voice.region.end) < SAME_REGION;
    voice.key = entry.key;
    this.#dropAudio(voice);

    if (sameRegion) {
      const { stretch, pitch } = entry.source;
      this.#follow(
        voice,
        voice.buffer.stretch(stretch, pitch).then(applied => {
          if (!applied) return null;
          return voice.buffer.get().then(audio => this.#upload(voice, audio));
        })
      );
      return;
    }
    voice.buffer.release();
    voice.region = region;
    voice.audioId = entry.source.audioId;
    voice.buffer = loadClipAudio(entry.source, entry.clip, this.#loader);
    this.#load(voice);
  }

  /** @param {Voice} voice */
  #load(voice) {
    this.#follow(
      voice,
      voice.buffer.get().then(audio => this.#upload(voice, audio))
    );
  }

  /**
   * A voice's audio into the mixer's memory, then marked there
   * @param {Voice} voice
   * @param {AudioBuffer} audio
   */
  async #upload(voice, audio) {
    // Kept first: a mixer being rebuilt sends it again once it runs
    voice.audio = audio;
    await this.#ensure();
    if (this.#voices.get(voice.id) !== voice || !this.#mixer) return true;
    const { heap, memory } = this.#mixer;
    const address = copySource(heap, memory, audio);
    if (address === null) {
      // At wasm32's maximum already: the clip cannot sound through this mixer (sources in memory)
      if (this.#mixer.maxBytes >= MAX_MEMORY) throw new Error(LABEL.MIXER_MEMORY_FULL);
      // Past the memory's maximum: silent and reported while it plays; rebuilt larger once stopped
      this.#outgrown = true;
      if (!this.#playing) this.#rebuild();
      return true;
    }
    voice.address = address;
    const order = [...this.#voices.keys()].sort().indexOf(voice.id);
    this.#send([
      ...this.#records(voice, order),
      sourceRecord(voice.slot, address, sourceChannels(audio), audio.length, true)
    ]);
    return true;
  }

  /** @param {Voice} voice */
  async #whenUploaded(voice) {
    for (let tries = 0; voice.address === null && tries < 100; tries++) {
      await new Promise(resolve => setTimeout(resolve, POLL));
    }
  }

  /**
   * The voice's audio goes: the mixer stops reading it, its memory is freed once it applied that
   * @param {Voice} voice
   */
  #dropAudio(voice) {
    voice.audio = null;
    if (voice.address === null) return;
    const sequence = this.#send([sourceRecord(voice.slot, 0, 2, 0, false)]);
    this.#leaving.push({ sequence, slots: [], addresses: [voice.address] });
    voice.address = null;
  }

  /** @param {string} id */
  #remove(id) {
    const voice = this.#voices.get(id);
    if (!voice) return;
    if (this.#audition?.clipId === id) this.#stopAudition();
    voice.buffer.release();
    this.#voices.delete(id);
    const sequence = this.#send([record(RECORD.VOICE_REMOVE, voice.slot)]);
    this.#leaving.push({
      sequence,
      slots: [voice.slot],
      addresses: voice.address === null ? [] : [voice.address]
    });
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
    return this.#mixer.link.send(records);
  }

  /** The mixer, started once: the module on the audio thread, its memory shared with this one */
  #ensure() {
    this.#starting ??= this.#start(FIRST_MEMORY).catch(error => {
      console.error('[audio] The mixer did not start:', error);
      throw error;
    });
    return this.#starting;
  }

  /** @param {number} maxBytes */
  async #start(maxBytes) {
    if (!crossOriginIsolated) {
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
    node.connect(context.destination);
    this.#mixer = {
      node,
      memory,
      maxBytes: Math.min(maxBytes, MAX_MEMORY),
      link: new MixerLink(memory, reply.layout),
      heap: new Heap(memory, reply.layout.heap)
    };
    this.#mixer.link.send([record(RECORD.EDGE, -1, [this.#edgeFade])]);
    const early = this.#early;
    this.#early = [];
    early.forEach(group => this.#mixer?.link.send(group));
  }

  /**
   * A shared memory cannot grow past its maximum: a new mixer with room for every clip's audio
   * and half more, the plan and the audio sent again
   */
  async #rebuild() {
    const old = this.#mixer;
    if (!old) return;
    this.#outgrown = false;
    const need = [...this.#voices.values()].reduce(
      (sum, voice) => sum + (voice.audio ? voice.audio.length * 8 : 0),
      0
    );
    this.#mixer = null;
    old.node.disconnect();
    this.#audition = null;
    this.#tapped = null;
    this.#leaving = [];
    this.#freeSlots = Array.from({ length: 1024 }, (_, i) => 1023 - i).filter(
      slot => ![...this.#voices.values()].some(voice => voice.slot === slot)
    );
    this.#voices.forEach(voice => {
      voice.address = null;
      voice.sentEq = null;
      voice.sentSolo = null;
    });
    this.#starting = this.#start(Math.ceil(need * 1.5) + FIRST_MEMORY / 4);
    await this.#starting;
    this.#placeAll();
    this.#voices.forEach(
      voice =>
        voice.audio && this.#upload(voice, voice.audio).catch(error => this.#failed(voice, error))
    );
  }

  #startPolling() {
    if (this.#poll) return;
    this.#poll = setInterval(() => this.#check(), POLL);
  }

  /** Free what the mixer let go, end an audition that ended, report silenced voices */
  #check() {
    const mixer = this.#mixer;
    if (!mixer) return;
    const status = mixer.link.status();
    this.#leaving = this.#leaving.filter(({ sequence, slots, addresses }) => {
      if (status.applied < sequence) return true;
      slots.forEach(slot => this.#freeSlots.push(slot));
      addresses.forEach(address => mixer.heap.free(address));
      return false;
    });
    if (this.#audition && status.audition === AUDITION.ENDED) {
      const { onEnded } = this.#audition;
      this.#audition = null;
      onEnded?.();
    }
    if (status.silenced !== (this.#status.playback.silenced ?? 0)) {
      this.#setStatus({
        ...this.#status,
        playback: { ...this.#status.playback, silenced: status.silenced }
      });
    }
    if (!this.#playing && !this.#audition && !this.#leaving.length) {
      clearInterval(this.#poll);
      this.#poll = undefined;
    }
  }

  /**
   * The last frames of an export that something still rings through: faded out by the edge
   * fade's curve (equal power, computed by the module)
   * @param {OfflineMixer} mixer
   * @param {Float32Array} left
   * @param {Float32Array} right
   * @param {number} sampleRate
   */
  #fadeEnd(mixer, left, right, sampleRate) {
    const frames = Math.min(left.length, toFrames(0.004, sampleRate));
    const { mx_fade_gain } = mixer.instance.exports;
    for (let i = 0; i < frames; i++) {
      const at = left.length - frames + i;
      const gain = mx_fade_gain(1, 1 - (i + 1) / frames);
      left[at] *= gain;
      right[at] *= gain;
    }
  }

  /** What reaches the speakers, from the master's tap */
  #capture() {
    /** @type {Recording['blocks']} */
    const blocks = [];
    // The play under way when it stopped, as AudioEngine reports it: its last block's mapping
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
      link.masterBlocks(from, to).forEach(item => {
        blocks.push({ frame: item.frame, channels: item.channels });
        if (item.timeline !== null) offset = item.timeline - item.frame;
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

  /** While it plays, compare the audio clock with the wall clock each second (as AudioEngine) */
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
