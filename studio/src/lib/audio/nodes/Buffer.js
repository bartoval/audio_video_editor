import AudioProcessor from '../AudioProcessor';
import BufferCache from '../BufferCache';
import { crop } from '../utils/BufferUtils';
import { AudioError } from '../errors/AudioError';
import { renderId } from '../renderId';

/**
 * Where a Buffer reads library audio and stores what it derives from it
 * (services/local/BufferLoader on this device)
 * @typedef {Object} AudioLoader
 * @property {(idTrack: string) => Promise<AudioBuffer|null>} loadFromCache
 * @property {(idTrack: string) => Promise<import('../peaks').Peaks|null>} [loadPeaks]
 * @property {(idTrack: string, buffer: AudioBuffer) => Promise<unknown>} [savePeaks]
 * @property {(id: string, buffer: AudioBuffer) => Promise<unknown>} [saveRender]
 * @property {(idTrack: string, start: number, end: number | undefined) => Promise<AudioBuffer|null>} [loadRegion]
 *   a region of a file, in seconds, read alone; null when it cannot be
 * @property {(idTrack: string) => Promise<{ uuid: string, id: string, channels: number, frames: number } | null>} [describe]
 *   where a file's conformed copy is, for the mixer's reader (ADR 016); null: not on this device
 */

/**
 * The audio a clip plays: a region of a library audio, rendered at a stretch and pitch.
 *
 * The region of the library audio is the source of truth. Renders (derived audio) are a
 * cache under an id made of the audio, region, stretch and pitch (renderId): a render
 * already made, by this clip or another, is reused; a missing one is rendered from the
 * region, never from an earlier render.
 */
export default class Buffer {
  /** @type {AudioLoader} */
  #loader;
  /** Id of the latest stretch request: older results are dropped (latest wins) */
  #stretchRequest = 0;
  /**
   * File the playing audio was decoded from and its range, in seconds (-1 = to the end).
   * Null for a render made in this session: stored peaks of a file would not match it.
   * @type {{ id: string, start: number, end: number } | null}
   */
  #source = null;
  /** The region of the library audio, unstretched: loaded when first needed */
  #sourceAudio = null;
  /** Keys this buffer holds in BufferCache */
  #cacheKeys = new Set();

  /**
   * @param {Object} options
   * @param {string | number} options.idTrack - library audio the clip plays from
   * @param {number} [options.sourceStart] - where the region starts in it, in seconds
   * @param {number} [options.sourceEnd] - where the region ends in it (default: its end)
   * @param {number} [options.stretchFactor] - output length / region length
   * @param {number} [options.pitchValue] - semitones
   * @param {AudioLoader} options.loader
   */
  constructor({ idTrack, sourceStart = 0, sourceEnd, stretchFactor = 1, pitchValue = 0, loader }) {
    this.sourceId = String(idTrack);
    this.sourceStart = Math.max(0, sourceStart || 0);
    this.sourceEnd = sourceEnd;
    this.stretchFactor = stretchFactor;
    this.pitchValue = pitchValue || 0;
    this.duration = 0;
    this.loaded = false;
    this.#loader = loader;
    this.buffer = this.#play(this.#stretchRequest);
  }

  /** Whether the audio is the region as it is (no stretch, no pitch) */
  #isNeutral() {
    return this.stretchFactor === 1 && !this.pitchValue;
  }

  #sourceFile() {
    return { id: this.sourceId, start: this.sourceStart, end: this.sourceEnd ?? -1 };
  }

  /** Id of the render of the region at the current stretch and pitch */
  #renderId() {
    const end = this.sourceEnd ?? Number.POSITIVE_INFINITY;

    return renderId({
      audioId: this.sourceId,
      start: this.sourceStart,
      end,
      stretch: this.stretchFactor,
      pitch: this.pitchValue
    });
  }

  /**
   * The audio to play at the current stretch and pitch: the region itself, a stored
   * render, or a new render of the region
   * @param {number} request
   * @returns {Promise<AudioBuffer>}
   */
  async #play(request) {
    if (this.#isNeutral()) {
      // The file is known before it is decoded: its stored peaks can be drawn already
      const file = this.#sourceFile();
      this.#source = file;

      return this.#ready(await this.#getSourceAudio(), request, file);
    }

    const id = this.#renderId();
    const stored = await this.#loadFile(id).catch(() => null);

    if (stored) {
      return this.#ready(stored, request, { id, start: -1, end: -1 });
    }

    const source = await this.#regionToStretch();
    const { buffer } = await AudioProcessor.stretch(source, this.stretchFactor, this.pitchValue);

    // The render is kept for later loads and for other clips that need the same one
    Promise.resolve(this.#loader.saveRender?.(id, buffer))
      .then(() => this.#rememberPeaks(id, buffer))
      .catch(error => console.warn('[Buffer] Failed to store the render:', error?.message));

    return this.#ready(buffer, request, null);
  }

  /**
   * Audio ready to play: it counts unless a newer stretch replaced it meanwhile
   * @param {AudioBuffer} audio
   * @param {number} request
   * @param {{ id: string, start: number, end: number } | null} file - where it was decoded from
   */
  #ready(audio, request, file) {
    this.loaded = true;

    if (request === this.#stretchRequest) {
      this.duration = audio.duration;
      this.#source = file;
    }

    return audio;
  }

  /**
   * The region to stretch: read alone from the conformed copy when the loader can (ADR 016),
   * else cut from the whole file
   * @returns {Promise<AudioBuffer>}
   */
  async #regionToStretch() {
    const region = await this.#loader.loadRegion?.(this.sourceId, this.sourceStart, this.sourceEnd);
    return region ?? this.#getSourceAudio();
  }

  /** @returns {Promise<AudioBuffer>} */
  #getSourceAudio() {
    if (!this.#sourceAudio) {
      this.#sourceAudio = this.#loadFile(this.sourceId).then(file => this.#cropSource(file));
    }

    return this.#sourceAudio;
  }

  #cropSource(file) {
    const end = this.sourceEnd ?? file.duration;

    if (this.sourceStart <= 0 && end >= file.duration) {
      return file;
    }

    return crop(file, this.sourceStart, Math.min(end, file.duration));
  }

  /**
   * A whole decoded file, from memory or from this device
   * @param {string} id
   * @returns {Promise<AudioBuffer>}
   */
  async #loadFile(id) {
    const cached = BufferCache.get(id);

    if (cached) {
      this.#hold(id, () => BufferCache.addRef(id));
      this.#rememberPeaks(id, cached);

      return cached;
    }

    const decoded = await this.#loader.loadFromCache(id);

    if (!decoded) {
      // Audio lives on this device only: a missing file cannot be fetched from anywhere
      throw AudioError.missing(id);
    }

    this.#hold(id, () => BufferCache.set(id, decoded));
    this.#rememberPeaks(id, decoded);

    return decoded;
  }

  #hold(id, take) {
    if (this.#cacheKeys.has(id)) {
      return;
    }

    take();
    this.#cacheKeys.add(id);
  }

  /** Let BufferCache evict the files this buffer used */
  release() {
    this.#cacheKeys.forEach(id => BufferCache.release(id));
    this.#cacheKeys.clear();
  }

  /**
   * Stored waveform peaks matching the playing audio, with the range to draw.
   * Null when there are none or the audio does not come straight from a file.
   * @returns {Promise<{ peaks: import('../peaks').Peaks, start: number, end: number } | null>}
   */
  async getPeaks() {
    const source = this.#source;

    if (!source || !this.#loader.loadPeaks) {
      return null;
    }

    const peaks = await this.#loader.loadPeaks(source.id).catch(() => null);

    // A stretch may have replaced the audio while reading
    if (!peaks || source !== this.#source) {
      return null;
    }

    return { peaks, start: source.start, end: source.end };
  }

  /**
   * Store the peaks of a whole decoded file for later loads (in the background).
   * @param {string} id
   * @param {AudioBuffer} audioBuffer
   */
  #rememberPeaks(id, audioBuffer) {
    if (!this.#loader.savePeaks || !audioBuffer) {
      return;
    }

    Promise.resolve(this.#loader.savePeaks(String(id), audioBuffer)).catch(err => {
      console.warn('[Buffer] Failed to store waveform peaks:', err?.message);
    });
  }

  /** Get buffer promise */
  get() {
    return this.buffer;
  }

  /**
   * Play the region at a new stretch and pitch. Requests can overlap (a slider sends
   * many): only the latest one updates the audio, so a slow older result can never
   * overwrite a newer one.
   * @param {number} stretchFactor - output length / region length
   * @param {number} [pitchValue] - semitones
   * @returns {Promise<boolean>} false when a newer request superseded this one
   */
  async stretch(stretchFactor, pitchValue = 0) {
    const request = ++this.#stretchRequest;
    this.stretchFactor = stretchFactor;
    this.pitchValue = pitchValue || 0;

    const playing = this.#play(request);
    await playing;

    if (request !== this.#stretchRequest) {
      return false;
    }

    this.buffer = playing;

    return true;
  }

  isLoaded() {
    return this.loaded;
  }

  setDuration(duration) {
    this.duration = duration;
  }

  getDuration() {
    return Math.round(this.duration * 100) / 100;
  }
}
