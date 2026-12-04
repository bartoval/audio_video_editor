// @ts-check

import { audioContext, resume } from './context';
import { DECLICK, declickIn, eqOf, fadesOf, startClip, toFrames, wireClip } from './graph';
import { loadClipAudio, regionOf } from './sources';
import { renderOffline } from './renderOffline';
import { mediaBands } from './media';
import { bufferToColumns, canDrawAt, peaksToColumns } from '../peaks';

/**
 * @typedef {import('../../../project/mix').Mix} Mix
 * @typedef {import('../../../project/mix').ClipMix} ClipMix
 * @typedef {import('../../../project/mix').ClipEntry} ClipEntry
 * @typedef {import('../../../project/eq').EqBand} EqBand
 * @typedef {import('../nodes/Buffer').AudioLoader} AudioLoader
 * @typedef {import('../nodes/Buffer').default} Buffer
 * @typedef {import('./graph').ClipNodes} ClipNodes
 * @typedef {import('../../../ui/waveform/Waveform').WaveformSource} WaveformSource
 */

/**
 * A clip's audio: loading while it is read or rendered; `version` counts the times it became
 * ready, so a new one (another stretch or pitch) can be told from the first
 * @typedef {{ state: 'loading' | 'ready' | 'error', version: number, error?: string }} ClipStatus
 */

/**
 * How playback keeps up. `overloaded`: in the last second the audio clock fell behind the wall
 * clock (render quanta late or missed), or the browser reported glitches; `behindMs`: how far the
 * audio clock fell behind since play; `glitches`: underruns the browser reports
 * (`playoutStats`), null where it reports none
 * `silenced`: voices of the play under way left silent because their audio was not there;
 * `starved`: frames played faded or silent because their audio came late (the WASM mixer,
 * ADR 016)
 * @typedef {{ overloaded: boolean, behindMs: number, glitches: number | null, silenced?: number, starved?: number }} PlaybackLoad
 */

/** @typedef {{ clips: Record<string, ClipStatus>, playback: PlaybackLoad }} EngineStatus */

/**
 * What the master played between `start()` and `stop()`
 * @typedef {Object} Recording
 * @property {Array<{ frame: number, channels: Float32Array[], timeline?: number | null, split?: number, after?: number }>} blocks
 *   128 frames each, with the context frame of their first; no channels: silence. From the WASM
 *   mixer also the timeline frame of their first (null while stopped), and where a loop's wrap
 *   falls in them: from `split` on they play from `after`
 * @property {number} timelineFrame - the timeline frame the first block played, for the play
 *   under way when it stopped
 * @property {AudioTimestamp} outputTimestamp - when it stopped: the context time at the output
 *   and its wall-clock time, to place the recording's frames in wall-clock time
 */

/**
 * @typedef {Object} Voice
 * @property {string} id
 * @property {ClipEntry} base - the clip as the mix has it
 * @property {ClipEntry | null} preview - laid over it, not in the project
 * @property {string} key - the source its audio was made for
 * @property {{ start: number, end: number }} region
 * @property {string} audioId
 * @property {Buffer} buffer
 * @property {ClipNodes | null} nodes - while it plays on the timeline
 * @property {number} clipZero - while it plays: the context time its time 0 plays at
 * @property {EqBand | null} solo
 * @property {number} token - a newer play or stop drops a pending one
 */

/** How far ahead every clip of a play is scheduled, s: one start time for all of them */
const LOOKAHEAD = 0.08;

/** How often playback is checked against the wall clock, ms */
const LOAD_CHECK = 1000;
/** A second of audio that took longer than this, in seconds of wall clock, ran late */
const LATE = 1.05;

/**
 * How far ahead a stop's fade starts, s: the audio thread renders ahead of `currentTime`, so a
 * fade starting now would already be over when it arrives, and the clips would stop at once
 */
const STOP_MARGIN = 0.02;

/** How fast the audition follows a change, s: quick, without clicks */
const RAMP = 0.01;

/** Regions closer than this are the same audio, s */
const SAME_REGION = 1e-9;

/**
 * The audio engine (ADR 015): it plays a mix, renders it offline and previews changes over it.
 * The only part of the app that knows Web Audio.
 */
export class AudioEngine {
  /** @type {AudioLoader} */
  #loader;
  /** @type {Map<string, Voice>} */
  #voices = new Map();
  /** The mix's edge fade, s */
  #edgeFade = 0;
  #playing = false;
  /** Timeline time playback starts from, or stood still at */
  #position = 0;
  /** Context frame at which timeline time 0 plays */
  #originFrame = 0;
  /** Id of the latest scheduling: an older one, still loading audio, gives up */
  #schedule = 0;
  /** @type {{ clipId: string, nodes: ClipNodes } | null} */
  #audition = null;
  #auditionToken = 0;
  /** @type {EngineStatus} */
  #status = { clips: {}, playback: { overloaded: false, behindMs: 0, glitches: null } };
  /** @type {ReturnType<typeof setInterval> | undefined} */
  #loadCheck;
  /** Everything heard passes here on its way to the speakers */
  /** @type {GainNode | null} */
  #masterNode = null;
  /** The timeline's clips pass here on their way to the master: starts and stops fade */
  /** @type {GainNode | null} */
  #transportNode = null;
  /** When the transport opened (context seconds), and whether it faded in */
  #opened = { at: 0, fading: false };
  /** @type {Promise<void> | null} */
  #captureModule = null;
  /** @type {Set<(status: EngineStatus) => void>} */
  #listeners = new Set();

  /** @param {{ loader: AudioLoader }} options - where clips' audio is read */
  constructor({ loader }) {
    this.#loader = loader;
  }

  /**
   * Follow a mix: voices come and go with its clips, and a changed clip is updated in place
   * @param {Mix} mix
   */
  setMix(mix) {
    this.#edgeFade = mix.edgeFade ?? 0;
    for (const id of this.#voices.keys()) {
      if (!mix.clips[id]) this.#remove(id);
    }

    for (const [id, clip] of Object.entries(mix.clips)) {
      const entry = { key: clip.source, source: mix.sources[clip.source], clip };
      const voice = this.#voices.get(id);

      if (!voice) {
        this.#add(id, entry);
      } else if (voice.base.clip !== clip) {
        const previous = this.#heard(voice);
        voice.base = entry;
        if (!voice.preview) this.#update(voice, previous);
      }
    }
  }

  /**
   * Hear a clip as given, not as the mix has it (the Inspector's draft, a band being dragged);
   * null hears the mix again
   * @param {string} clipId
   * @param {ClipEntry | null} entry
   */
  setPreview(clipId, entry) {
    const voice = this.#voices.get(clipId);
    if (!voice) return;

    const previous = this.#heard(voice);
    voice.preview = entry;
    this.#update(voice, previous);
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
    voice.nodes?.eq.listen(band);
    if (this.#audition?.clipId === clipId) this.#audition.nodes.eq.listen(band);
  }

  /**
   * Play the timeline from a time (default: where it stopped)
   * @param {number} [time] - timeline seconds
   */
  play(time = this.#position) {
    if (this.#playing) return;

    const { currentTime, sampleRate } = audioContext();
    resume();
    this.#playing = true;
    this.#position = time;
    const startsAt = Math.ceil((currentTime + LOOKAHEAD) * sampleRate);
    this.#originFrame = startsAt - toFrames(time, sampleRate);
    this.#open(startsAt / sampleRate, toFrames(time, sampleRate) > 0);
    this.#scheduleFrom(time);
    this.#watchLoad();
  }

  /**
   * Stop the timeline and stand at a time
   * @param {number} time - timeline seconds
   */
  pause(time) {
    clearInterval(this.#loadCheck);
    if (this.#playing) this.#fadeOut([...this.#voices.values()]);
    else this.#voices.forEach(voice => this.#stopVoice(voice));
    this.#playing = false;
    this.#position = time;
  }

  /**
   * The timeline time being heard now: the frame at the speakers (`getOutputTimestamp()`, which
   * counts the output's latency), back on the timeline. Null while it does not play, and until
   * the play's first frame is heard: the picture should not move before the sound does.
   * @returns {number | null} timeline seconds
   */
  heardTime() {
    if (!this.#playing) return null;

    const { sampleRate } = audioContext();
    const { contextTime, performanceTime } = audioContext().getOutputTimestamp();
    if (contextTime === undefined || performanceTime === undefined) return null;

    // The output's time when it was read, moved on to now
    const heard = contextTime + (performance.now() - performanceTime) / 1000;
    const time = heard - this.#originFrame / sampleRate;

    return time < this.#position ? null : time;
  }

  /** @param {number} time - timeline seconds */
  seek(time) {
    this.pause(time);
  }

  /** Stop and go back to the start */
  stop() {
    this.pause(0);
  }

  /**
   * Loop a range of the timeline, or none
   * @param {{ start: number, end: number } | null} _range - seconds
   * @returns {boolean} false: this engine does not wrap by itself; the transport pauses and
   *   plays again at the loop's end
   */
  setLoop(_range) {
    return false;
  }

  /**
   * Render a mix offline, through the nodes playback uses (the export)
   * @param {Mix} mix
   * @param {{ start?: number, end: number, sampleRate?: number }} range - seconds
   */
  renderOffline(mix, range) {
    return renderOffline(mix, { ...range, loader: this.#loader });
  }

  /**
   * The export in pieces, as the mixer gives it (ADR 016): this engine renders the whole mix
   * first, then hands it on a second at a time
   * @param {Mix} mix
   * @param {{ start?: number, end: number, signal?: AbortSignal }} range - seconds
   * @returns {AsyncGenerator<[Float32Array<ArrayBuffer>, Float32Array<ArrayBuffer>]>}
   */
  async *renderPieces(mix, { signal, ...range }) {
    const rendered = await this.renderOffline(mix, range);
    const [left, right] = [0, 1].map(channel => rendered.getChannelData(channel));
    for (let at = 0; at < rendered.length; at += rendered.sampleRate) {
      signal?.throwIfAborted();
      yield [left.slice(at, at + rendered.sampleRate), right.slice(at, at + rendered.sampleRate)];
    }
  }

  /**
   * Play one clip alone, as it is heard (overrides included, no fades), from a time in it:
   * the Inspector's preview. One at a time.
   * @param {string} clipId
   * @param {{ from?: number, onEnded?: () => void }} [options] - from: seconds into the clip
   * @returns {Promise<{ from: number, currentTime: () => number, stop: () => void } | null>}
   *   null when the clip is gone or a newer audition started meanwhile
   */
  async audition(clipId, { from = 0, onEnded } = {}) {
    this.#stopAudition();
    const voice = this.#voices.get(clipId);
    if (!voice) return null;

    const token = ++this.#auditionToken;
    const buffer = await voice.buffer.get();
    await resume();

    if (token !== this.#auditionToken || this.#voices.get(clipId) !== voice) return null;

    const { clip } = this.#heard(voice);
    const context = audioContext();
    const offset = from >= buffer.duration ? 0 : from;
    const nodes = wireClip(context, this.#master(), {
      buffer,
      gain: clip.gain,
      pan: clip.pan,
      eq: eqOf(clip),
      solo: voice.solo,
      fades: []
    });
    nodes.source.onended = () => {
      if (this.#audition?.nodes !== nodes) return;
      this.#stopAudition();
      onEnded?.();
    };
    nodes.start(0, offset);
    this.#audition = { clipId, nodes };
    const startedAt = context.currentTime - offset;

    return {
      from: offset,
      currentTime: () => context.currentTime - startedAt,
      stop: () => {
        if (this.#audition?.nodes === nodes) this.#stopAudition();
      }
    };
  }

  /**
   * What a clip plays, to draw it: its waveform (min/max columns, never PCM) and the state of
   * its audio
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

          if (!buffer) {
            return new Float32Array(Math.max(1, Math.floor(columns)) * 2);
          }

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
   * What reaches the speakers, recorded from the master: `start()`, then `stop()` gives its
   * blocks of 128 frames, the context frame of the first, and the timeline frame it played
   * @overload
   * @param {'master'} target
   * @param {'capture'} kind
   * @returns {{ start: () => Promise<void>, stop: () => Promise<Recording> }}
   */
  /**
   * A clip's spectrum after its EQ, around each frequency, in dB: the audition's, else the
   * timeline's; null while it does not play
   * @overload
   * @param {string} target - a clip
   * @param {'spectrum'} kind
   * @returns {{ read: (frequencies: number[]) => number[] | null }}
   */
  /**
   * How loud a media element playing outside the mix is, band by band (the library's player).
   * From the first tap the element is heard through the app's context.
   * @overload
   * @param {HTMLMediaElement} target
   * @param {'bands'} kind
   * @returns {import('./media').BandsTap}
   */
  /**
   * The only way to measure what plays: no analyser outside the engine
   * @param {string | HTMLMediaElement} target
   * @param {'spectrum' | 'bands' | 'capture'} kind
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
      read: (/** @type {number[]} */ frequencies) => {
        const nodes =
          this.#audition?.clipId === target
            ? this.#audition.nodes
            : this.#voices.get(target)?.nodes;

        return nodes ? nodes.eq.spectrum(frequencies) : null;
      }
    };
  }

  /** Which clips' audio is ready, read-only */
  status = {
    get: () => this.#status,
    /**
     * @param {(status: EngineStatus) => void} listener
     * @returns {() => void} unsubscribe
     */
    subscribe: listener => {
      this.#listeners.add(listener);

      return () => this.#listeners.delete(listener);
    }
  };

  /** @param {Voice} voice */
  #heard(voice) {
    return voice.preview ?? voice.base;
  }

  /**
   * @param {string} id
   * @param {ClipEntry} entry
   */
  #add(id, entry) {
    const region = regionOf(entry.source, entry.clip);
    /** @type {Voice} */
    const voice = {
      id,
      base: entry,
      preview: null,
      key: entry.key,
      region,
      audioId: entry.source.audioId,
      buffer: loadClipAudio(entry.source, entry.clip, this.#loader),
      nodes: null,
      clipZero: 0,
      solo: null,
      token: 0
    };
    this.#voices.set(id, voice);
    this.#follow(voice, voice.buffer.get());
  }

  /** @param {string} id */
  #remove(id) {
    const voice = this.#voices.get(id);
    if (!voice) return;

    this.#stopVoice(voice);
    if (this.#audition?.clipId === id) this.#stopAudition();
    voice.buffer.release();
    this.#voices.delete(id);
    const { [id]: _gone, ...clips } = this.#status.clips;
    this.#setStatus({ ...this.#status, clips });
  }

  /**
   * The clip is heard differently: its audio follows a new source, its playing nodes the
   * new values
   * @param {Voice} voice
   * @param {ClipEntry} previous - what it was heard as
   */
  #update(voice, previous) {
    const entry = this.#heard(voice);

    if (entry.key !== voice.key) this.#changeSource(voice, entry);

    const { clip } = entry;
    const before = previous.clip;
    const { nodes } = voice;

    // A muted clip is not in the graph: muting lets its nodes go, unmuting starts it again
    if (nodes && clip.muted) {
      this.#stopVoice(voice);
    } else if (!nodes && before.muted && !clip.muted && this.#playing) {
      this.#joinPlayback(voice);
    }

    if (nodes && !clip.muted) {
      if (clip.gain !== before.gain) nodes.volume.setMasterGain(clip.gain);
      if (clip.pan !== before.pan) nodes.pan.setValue(clip.pan);
      if (eqOf(clip) !== eqOf(before)) nodes.eq.set(eqOf(clip), { smooth: true });
      // The fades again, from where the clip is now
      nodes.volume.setVolumeData(
        fadesOf(clip, this.#edgeFade),
        voice.clipZero,
        audioContext().currentTime - voice.clipZero
      );
    }

    if (this.#audition?.clipId === voice.id) {
      const audition = this.#audition.nodes;
      const now = audioContext().currentTime;
      audition.volume.master?.gain.setTargetAtTime(clip.gain, now, RAMP);
      audition.pan.setValue(clip.pan);
      audition.eq.set(eqOf(clip), { smooth: true });
    }
  }

  /**
   * Another source: the same region at another stretch or pitch is rendered from the region
   * already read; another region is read again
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

    if (sameRegion) {
      const { stretch, pitch } = entry.source;
      this.#follow(
        voice,
        voice.buffer.stretch(stretch, pitch).then(applied => (applied ? true : null))
      );

      return;
    }

    voice.buffer.release();
    voice.region = region;
    voice.audioId = entry.source.audioId;
    voice.buffer = loadClipAudio(entry.source, entry.clip, this.#loader);
    this.#follow(voice, voice.buffer.get());
  }

  /**
   * Report a voice's audio loading, then ready or failed. A null result is superseded by a
   * newer request, which reports for itself.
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
      .catch(error => {
        if (this.#voices.get(id) !== voice) return;
        console.warn('[audio] Could not load a clip:', error);
        this.#setClip(id, {
          state: 'error',
          version: this.#status.clips[id]?.version ?? 0,
          error: error?.message ?? String(error)
        });
      });
  }

  /**
   * Start every clip still to play from a timeline time, all at the context time `origin`
   * maps it to. A clip whose audio is ready only after that time would start late, out of
   * step: then every clip starts again together, a little later, where the timeline is then.
   * @param {number} from - timeline seconds
   */
  #scheduleFrom(from) {
    const context = audioContext();
    const schedule = ++this.#schedule;
    const startsAt = (this.#originFrame + toFrames(from, context.sampleRate)) / context.sampleRate;
    let late = false;
    const voices = [...this.#voices.values()].filter(voice => {
      const { clip } = this.#heard(voice);
      return !clip.muted && from < clip.start + clip.duration;
    });

    const starting = voices.map(voice => {
      const token = ++voice.token;

      return voice.buffer
        .get()
        .then(buffer => {
          if (schedule !== this.#schedule || token !== voice.token || !this.#playing) return;
          if (context.currentTime > startsAt) {
            late = true;
            return;
          }
          this.#startVoice(voice, buffer, from);
        })
        .catch(error => console.warn('[audio] Could not play a clip:', error));
    });

    Promise.all(starting).then(() => {
      if (!late || schedule !== this.#schedule || !this.#playing) return;
      this.#fadeOut(voices);
      const { currentTime, sampleRate } = context;
      const now = Math.ceil((currentTime + LOOKAHEAD) * sampleRate);
      this.#open(now / sampleRate, true);
      this.#scheduleFrom((now - this.#originFrame) / sampleRate);
    });
  }

  /**
   * A clip joins the playback under way (unmuted while playing): it starts where the timeline
   * will be a lookahead from now, in step with the others
   * @param {Voice} voice
   */
  #joinPlayback(voice) {
    const token = ++voice.token;

    voice.buffer
      .get()
      .then(buffer => {
        const { clip } = this.#heard(voice);
        if (token !== voice.token || !this.#playing || voice.nodes || clip.muted) return;

        const { currentTime, sampleRate } = audioContext();
        const now = Math.ceil((currentTime + LOOKAHEAD) * sampleRate);
        const from = (now - this.#originFrame) / sampleRate;
        if (from < clip.start + clip.duration) this.#startVoice(voice, buffer, from);
      })
      .catch(error => console.warn('[audio] Could not play a clip:', error));
  }

  /**
   * @param {Voice} voice
   * @param {AudioBuffer} buffer
   * @param {number} from - timeline seconds
   */
  #startVoice(voice, buffer, from) {
    const { clip } = this.#heard(voice);
    const context = audioContext();
    voice.nodes = wireClip(context, this.#transport(), {
      buffer,
      gain: clip.gain,
      pan: clip.pan,
      eq: eqOf(clip),
      solo: voice.solo,
      fades: fadesOf(clip, this.#edgeFade)
    });
    voice.clipZero =
      (this.#originFrame + toFrames(clip.start, context.sampleRate)) / context.sampleRate;
    startClip(voice.nodes, {
      originFrame: this.#originFrame,
      from,
      start: clip.start,
      sampleRate: context.sampleRate
    });
  }

  /** @param {Voice} voice */
  #stopVoice(voice) {
    voice.token++;
    voice.nodes?.release();
    voice.nodes = null;
  }

  #stopAudition() {
    this.#auditionToken++;
    this.#audition?.nodes.release();
    this.#audition = null;
  }

  /**
   * Stop clips without a click: the transport fades out over DECLICK, a moment from now (the
   * audio thread is ahead), the clips stop as it ends and their nodes go a little after
   * @param {Voice[]} voices
   */
  #fadeOut(voices) {
    const start = audioContext().currentTime + STOP_MARGIN;
    const end = start + DECLICK;
    const { gain } = this.#transport();
    // From the level it has then (cancelAndHoldAtTime let a ramp jump in Chrome)
    const { at, fading } = this.#opened;
    const level = start < at ? 0 : fading ? Math.min(1, (start - at) / DECLICK) : 1;
    gain.cancelScheduledValues(start);
    gain.setValueAtTime(level, start);
    gain.linearRampToValueAtTime(0, end);

    const leaving = voices.flatMap(voice => {
      voice.token++;
      const { nodes } = voice;
      voice.nodes = null;
      nodes?.stopAt(end);
      return nodes ? [nodes] : [];
    });
    setTimeout(
      () => leaving.forEach(nodes => nodes.release()),
      (STOP_MARGIN + DECLICK) * 1000 + 50
    );
  }

  /**
   * Open the transport at a context time: at once from the timeline's start, with a fade inside
   * it (clips already sounding there would jump from silence)
   * @param {number} at - context seconds
   * @param {boolean} fading
   */
  #open(at, fading) {
    const { gain } = this.#transport();
    if (fading) declickIn(gain, at);
    else gain.setValueAtTime(1, at);
    this.#opened = { at, fading };
  }

  /** The timeline's bus, before the master */
  #transport() {
    const master = this.#master();
    if (this.#transportNode?.context !== master.context) {
      this.#transportNode = master.context.createGain();
      this.#transportNode.connect(master);
    }
    return this.#transportNode;
  }

  /** The master bus, made with the app's context */
  #master() {
    const context = audioContext();
    if (this.#masterNode?.context !== context) {
      this.#masterNode = context.createGain();
      this.#masterNode.connect(context.destination);
    }
    return this.#masterNode;
  }

  /** A recording of the master */
  #capture() {
    const context = audioContext();
    /** @type {AudioWorkletNode | null} */
    let node = null;
    /** @type {Recording['blocks']} */
    const blocks = [];
    /** @type {() => void} */
    let finished = () => {};

    return {
      start: async () => {
        this.#captureModule ??= context.audioWorklet.addModule(
          new URL('./capture-worklet.js', import.meta.url)
        );
        await this.#captureModule;
        await resume();
        node = new AudioWorkletNode(context, 'engine-capture', {
          channelCount: 2,
          channelCountMode: 'explicit'
        });
        const recorder = node;
        recorder.port.onmessage = ({ data }) => {
          if (data.done) finished();
          else blocks.push(data);
        };
        this.#master().connect(recorder);
        // Pulled by the speakers, heard as nothing
        const silent = context.createGain();
        silent.gain.value = 0;
        recorder.connect(silent).connect(context.destination);
        recorder.port.postMessage('start');
      },
      stop: async () => {
        if (!node)
          return { blocks: [], timelineFrame: 0, outputTimestamp: context.getOutputTimestamp() };
        const recorder = node;
        const done = new Promise(resolve => (finished = () => resolve(undefined)));
        recorder.port.postMessage('stop');
        await done;
        this.#master().disconnect(recorder);
        recorder.disconnect();
        node = null;
        return {
          blocks,
          timelineFrame: (blocks[0]?.frame ?? 0) - this.#originFrame,
          outputTimestamp: context.getOutputTimestamp()
        };
      }
    };
  }

  /**
   * While it plays, compare the audio clock with the wall clock each second, and read the
   * browser's glitch count where it has one: the status says when playback cannot keep up
   */
  #watchLoad() {
    clearInterval(this.#loadCheck);
    const context = audioContext();
    /** @type {{ playoutStats?: { fallbackFramesEvents: number } }} */
    const stats = /** @type {unknown} */ (context);
    const glitchesAt = () => stats.playoutStats?.fallbackFramesEvents ?? null;
    const startGlitches = glitchesAt();
    let audio = context.currentTime;
    let wall = performance.now();
    let behindMs = 0;
    let glitches = startGlitches === null ? null : 0;
    this.#setStatus({ ...this.#status, playback: { overloaded: false, behindMs, glitches } });

    this.#loadCheck = setInterval(() => {
      const audioNow = context.currentTime;
      const wallNow = performance.now();
      const audioSeconds = audioNow - audio;
      const wallSeconds = (wallNow - wall) / 1000;
      const late = wallSeconds > audioSeconds * LATE;
      behindMs += Math.max(0, wallSeconds - audioSeconds) * 1000;
      const before = glitches;
      glitches = startGlitches === null ? null : (glitchesAt() ?? startGlitches) - startGlitches;
      audio = audioNow;
      wall = wallNow;
      this.#setStatus({
        ...this.#status,
        playback: { overloaded: late || (glitches ?? 0) > (before ?? 0), behindMs, glitches }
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
