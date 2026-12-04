// @ts-check

import { getUuid } from '../../../../services/workspace';
import IndexedDB from '../../../../services/local/IndexedDB';
import * as LocalMedia from '../../../../services/local/LocalMedia';
import * as VideoThumbs from '../../../../services/local/VideoThumbs';
import { readMp4Track } from '../../../../lib/video/mp4';
import { canDecode, decodeThumbnails, thumbSize } from '../../../../lib/video/decodeThumbnails';
import { createThumbSeeker } from '../../../../lib/video/seekThumbnails';
import { computed, fromStore } from '../../../../lib/signal';
import { project } from '../../../../project';
import ThumbsView, { THUMB_HEIGHT } from './ThumbsView';

/** Grid of decoded thumbnails: every 0.5 s, at most 2000 per video */
const MIN_INTERVAL = 0.5;
const MAX_THUMBS = 2000;

/** @param {{ type?: string, time: number }[]} markers */
const sceneStarts = markers =>
  markers.filter(marker => marker.type === 'scene').map(marker => marker.time);

/**
 * Thumbnails of the project's video for the strip, from (in order of preference):
 * 1. the strip stored for this video;
 * 2. WebCodecs: keyframes at once, then a thumbnail every grid step, stored when done;
 * 3. seeking a <video> for the visible tiles, when WebCodecs cannot read the file.
 * Scene markers start the strip's tiles.
 */
export default class ThumbsPresenter {
  /** @type {ThumbsView} */
  #view;
  /** Counts the videos loaded: work for an older one stops */
  #generation = 0;
  /** @type {AbortController | null} */
  #decoding = null;
  /** @type {import('../../../../lib/video/seekThumbnails').ThumbSeeker | null} */
  #seeker = null;

  /** @param {HTMLElement} $parent */
  constructor($parent) {
    const markers = fromStore(project, () => project.getProject().markers);

    this.#view = new ThumbsView($parent, {
      cuts: computed(() => sceneStarts(markers.get())),
      onMissing: times => this.#seeker?.request(times)
    });
  }

  /**
   * Show the thumbnails of the open project's video, over a timeline of `duration`
   * @param {number} duration - seconds
   */
  async init(duration) {
    const generation = this.#reset();
    const current = () => generation === this.#generation;
    this.#view.setDuration(duration);

    const uuid = getUuid();
    const id = (await IndexedDB.getWorkspace(uuid))?.videoInfo?.localMediaId;
    if (!id) return true;
    const record = await LocalMedia.get(uuid, id);
    if (!current() || !record?.blob) return true;
    this.#view.setVideo(record.blob);

    const stored = await VideoThumbs.get(uuid, id);
    if (!current()) return true;
    if (stored) {
      this.#view.setThumbWidth(stored.width);
      this.#view.setThumbs(stored.images.map((image, i) => ({ time: i * stored.interval, image })));
      return true;
    }

    const track = await readMp4Track(record.blob);
    const decodable = track && (await canDecode(track));
    if (!current()) return true;

    if (decodable) this.#decode(uuid, id, record.blob, track);
    else await this.#seek(record.blob, generation);

    return true;
  }

  /** @param {boolean} loading - a new video is coming: the strip empties */
  setLoading(loading) {
    if (loading) this.#reset();
  }

  /**
   * @param {number} _width
   * @param {number} posX - px
   */
  zoom(_width, posX) {
    return this.moveTo(posX);
  }

  /** @param {number} posX - px */
  moveTo(posX) {
    this.#view.moveTo(posX);
    return true;
  }

  destroy() {
    this.#reset();
    this.#view.destroy();
  }

  /** Stops any work on the previous video and empties the strip */
  #reset() {
    this.#decoding?.abort();
    this.#decoding = null;
    this.#seeker?.destroy();
    this.#seeker = null;
    this.#view.clear();

    return ++this.#generation;
  }

  /**
   * @param {string} uuid
   * @param {string} id
   * @param {Blob} blob
   * @param {import('../../../../lib/video/mp4').Mp4Track} track
   */
  #decode(uuid, id, blob, track) {
    const size = thumbSize(track, THUMB_HEIGHT);
    const duration = track.samples.reduce((max, sample) => Math.max(max, sample.time), 0);
    const interval = Math.max(MIN_INTERVAL, duration / MAX_THUMBS);
    const decoding = new AbortController();
    const generation = this.#generation;
    this.#decoding = decoding;
    this.#view.setThumbWidth(size.width);

    decodeThumbnails(blob, track, {
      interval,
      size,
      signal: decoding.signal,
      onPreview: (time, image) => this.#view.addThumb(time, image)
    })
      .then(images => {
        if (decoding.signal.aborted) return;
        this.#view.setThumbs(images.map((image, i) => ({ time: i * interval, image })));
        return VideoThumbs.save(uuid, id, { interval, ...size, images });
      })
      .catch(error => {
        if (decoding.signal.aborted) return;
        console.warn('[Thumbs] Decoding failed, seeking instead:', error?.message);
        this.#seek(blob, generation);
      });
  }

  /**
   * Fallback: seeks a <video> to the visible tiles that have no close thumbnail
   * @param {Blob} blob
   * @param {number} generation
   */
  async #seek(blob, generation) {
    const seeker = await createThumbSeeker(blob, {
      height: THUMB_HEIGHT,
      onThumb: (time, image) => this.#view.addThumb(time, image)
    });
    if (!seeker) return;
    if (generation !== this.#generation) {
      seeker.destroy();
      return;
    }

    this.#seeker = seeker;
    // The next draw asks the seeker for the visible tiles
    this.#view.setThumbWidth(seeker.width);
  }
}
