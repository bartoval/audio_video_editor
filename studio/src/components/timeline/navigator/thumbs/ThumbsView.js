// @ts-check

import { View, getPosXFromTime, getTimeFromPosX } from '../../../../lib';
import { effect } from '../../../../lib/signal';
import { waitForVideo } from '../../../../lib/video/waitForVideo';

/** Height of the strip and of its thumbnails, px */
export const THUMB_HEIGHT = 80;
/** Hover preview height: larger than the strip, its frame read from the video itself */
const PREVIEW_HEIGHT = 180;
/** The preview appears once the pointer rests this long on the strip, not while it crosses it */
const PREVIEW_DELAY = 250;
/** Visible tiles at most: scene cuts can split the strip into many narrow ones */
const MAX_SLOTS = 160;
/** A scene narrower than this, in pixels, gets no tile of its own at this zoom */
const MIN_TILE = 12;

/**
 * @typedef {Object} ThumbsViewOptions
 * @property {import('../../../../lib/signal').ReadonlySignal<number[]>} cuts - seconds where
 *   scenes start
 * @property {(times: number[]) => void} onMissing - after each draw: the times of the visible
 *   tiles that have no thumbnail close to them
 */

/**
 * Thumbnail strip of the video (ThumbsPresenter gives it the thumbnails). Tiles follow the
 * scene cuts: each scene starts with a tile of its first frame and no tile crosses a cut, so a
 * tile narrower than a thumbnail shows the middle of it; inside a scene, tiles repeat at the
 * thumbnail width. Each tile shows the first thumbnail at its time within its scene.
 */
export default class ThumbsView extends View {
  /** @type {HTMLDivElement} */
  #$container;
  #duration = 0;
  #posX = 0;
  #width = THUMB_HEIGHT;
  /** @type {{ time: number, url: string }[]} sorted by time */
  #entries = [];
  /** Seconds where scenes start (scene markers), sorted */
  /** @type {number[]} */
  #cuts = [];
  /** @type {Map<string, { li: HTMLLIElement, img: HTMLImageElement, url: string | null }>} */
  #slots = new Map();
  #frame = 0;
  #resize = new ResizeObserver(() => this.#schedule());
  /** @type {{ el: HTMLElement, frame: HTMLElement, image: HTMLImageElement, canvas: HTMLCanvasElement } | null} */
  #preview = null;
  /** The video file, read again for sharp preview frames */
  /** @type {Blob | null} */
  #blob = null;
  /** @type {{ video: HTMLVideoElement, url: string, ready: Promise<void> } | null} */
  #previewVideo = null;
  /** Time the preview should show; null while hidden */
  /** @type {number | null} */
  #previewTime = null;
  #previewSeeking = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  #previewTimer;
  /** @type {(times: number[]) => void} */
  #onMissing;
  /** @type {() => void} */
  #disposeCuts;

  /**
   * @param {HTMLElement} parent
   * @param {ThumbsViewOptions} options
   */
  constructor(parent, { cuts, onMissing }) {
    super(parent);
    this.#onMissing = onMissing;
    this.mount();
    this.#resize.observe(parent);
    this.#disposeCuts = effect(() => this.#setCuts(cuts.get()));
  }

  render() {
    this.#$container = document.createElement('div');
    this.#$container.className = 'thumbs thumbs-tiled';
    this.#$container.dataset.testid = 'thumbs-container';
    this.$node = document.createElement('ul');
    this.$node.className = 'thumbs__list';
    this.#$container.appendChild(this.$node);
    this.$parent.appendChild(this.#$container);
    this.#$container.addEventListener('pointermove', this.#handleHover);
    this.#$container.addEventListener('pointerleave', this.#hidePreview);
  }

  /** The preview follows the pointer once shown; before that it waits for the pointer to rest */
  #handleHover = event => {
    const { clientX } = event;

    if (this.#preview?.el.classList.contains('visible')) {
      this.#showPreview(clientX);
      return;
    }

    clearTimeout(this.#previewTimer);
    this.#previewTimer = setTimeout(() => this.#showPreview(clientX), PREVIEW_DELAY);
  };

  /**
   * Shows the frame under the pointer, larger than the strip: the nearest thumbnail at once,
   * then the exact frame read from the video
   * @param {number} clientX
   */
  #showPreview(clientX) {
    const rect = this.#$container.getBoundingClientRect();
    const time = Math.min(
      this.#duration,
      Math.max(0, getTimeFromPosX(clientX - rect.left + this.#posX))
    );
    const entry = this.#nearest(time);

    if (!entry) {
      this.#hidePreview();
      return;
    }

    const preview = this.#previewElement();
    const isNew = !preview.el.classList.contains('visible');
    const frameHeight = PREVIEW_HEIGHT;
    const frameWidth = Math.round((PREVIEW_HEIGHT * this.#width) / THUMB_HEIGHT);

    preview.frame.style.width = `${frameWidth}px`;
    preview.frame.style.height = `${frameHeight}px`;

    if (preview.image.getAttribute('src') !== entry.url) {
      preview.image.src = entry.url;
    }

    // A new hover starts on the thumbnail; later moves keep the last sharp frame until the next
    if (isNew) {
      preview.canvas.hidden = true;
    }

    this.#previewTime = time;
    this.#seekPreview();
    preview.el.classList.add('visible');

    const { offsetWidth: width, offsetHeight: height } = preview.el;
    const margin = 8;
    const left = Math.min(
      window.innerWidth - width - margin,
      Math.max(margin, clientX - width / 2)
    );
    const above = rect.top - height - margin;
    preview.el.style.left = `${left}px`;
    preview.el.style.top = `${above >= margin ? above : rect.bottom + margin}px`;
  }

  #hidePreview = () => {
    clearTimeout(this.#previewTimer);
    this.#previewTime = null;
    this.#preview?.el.classList.remove('visible');
  };

  #previewElement() {
    if (!this.#preview) {
      const el = document.createElement('div');
      el.className = 'thumb-preview';
      el.setAttribute('aria-hidden', 'true');
      const frame = document.createElement('div');
      frame.className = 'thumb-preview__frame';
      const image = document.createElement('img');
      image.className = 'thumb-preview__image';
      image.alt = '';
      const canvas = document.createElement('canvas');
      canvas.className = 'thumb-preview__sharp';
      canvas.hidden = true;
      frame.append(image, canvas);
      el.append(frame);
      document.body.appendChild(el);
      this.#preview = { el, frame, image, canvas };
    }

    return this.#preview;
  }

  /** A hidden <video> of the local file, for frames at full resolution */
  #previewPlayer() {
    if (!this.#previewVideo && this.#blob) {
      const video = document.createElement('video');
      const url = URL.createObjectURL(this.#blob);
      video.muted = true;
      video.preload = 'auto';
      video.src = url;
      this.#previewVideo = { video, url, ready: waitForVideo(video, 'loadeddata') };
    }

    return this.#previewVideo;
  }

  #releasePreviewVideo() {
    const player = this.#previewVideo;
    this.#previewVideo = null;

    if (player) {
      player.video.removeAttribute('src');
      player.video.load();
      URL.revokeObjectURL(player.url);
    }
  }

  /** Seeks to the wanted time and draws it; one seek at a time, the latest time wins */
  async #seekPreview() {
    const player = this.#previewPlayer();

    if (this.#previewSeeking || !player) {
      return;
    }

    this.#previewSeeking = true;

    try {
      await player.ready;

      while (this.#previewTime !== null && player === this.#previewVideo) {
        const time = this.#previewTime;
        const { video } = player;
        const target = Math.min(video.duration - 0.001, time);

        if (Math.abs(video.currentTime - target) > 0.001) {
          const seeked = waitForVideo(video, 'seeked');
          video.currentTime = target;
          await seeked;
        }

        if (this.#previewTime === null || player !== this.#previewVideo) {
          break;
        }

        this.#drawPreviewFrame(video);

        if (this.#previewTime === time) {
          break;
        }
      }
    } catch {
      /* The thumbnail stays: the video could not give this frame */
    } finally {
      this.#previewSeeking = false;
    }
  }

  /** @param {HTMLVideoElement} video */
  #drawPreviewFrame(video) {
    const preview = this.#preview;

    if (!preview) {
      return;
    }

    const { canvas, frame } = preview;
    const dpr = window.devicePixelRatio || 1;
    const width = Math.round(frame.clientWidth * dpr);
    const height = Math.round(frame.clientHeight * dpr);

    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width;
      canvas.height = height;
    }

    canvas.getContext('2d')?.drawImage(video, 0, 0, width, height);
    canvas.hidden = false;
  }

  /** @param {number} duration - seconds */
  setDuration(duration) {
    this.#duration = duration;
    this.#schedule();
  }

  /** @param {number} width - of a thumbnail, px */
  setThumbWidth(width) {
    this.#width = width;
    this.#schedule();
  }

  /**
   * The video the hover preview reads its sharp frames from
   * @param {Blob | null} blob
   */
  setVideo(blob) {
    this.#releasePreviewVideo();
    this.#blob = blob;
  }

  /**
   * All the thumbnails, replacing those shown
   * @param {{ time: number, image: Blob }[]} list - sorted by time
   */
  setThumbs(list) {
    this.#setEntries(list);
  }

  /**
   * One more thumbnail, while the others are still coming
   * @param {number} time
   * @param {Blob} image
   */
  addThumb(time, image) {
    this.#add(time, image);
  }

  /** Empties the strip: no thumbnails, no preview */
  clear() {
    this.#hidePreview();
    this.setVideo(null);
    this.#setEntries([]);
    this.#slots.clear();
    this.$node.replaceChildren();
  }

  /**
   * Where scenes start: tiles begin at these times and never cross them
   * @param {number[]} times - seconds
   */
  #setCuts(times) {
    const cuts = [...new Set(times)].filter(time => time > 0).sort((a, b) => a - b);

    if (cuts.length === this.#cuts.length && cuts.every((time, i) => time === this.#cuts[i])) {
      return;
    }

    this.#cuts = cuts;
    this.#schedule();
  }

  /** @param {number} posX - px */
  moveTo(posX) {
    this.#posX = posX;
    this.$node.style.transform = `translateX(${-posX}px)`;
    this.#schedule();
  }

  /** @param {{ time: number, image: Blob }[]} list sorted by time */
  #setEntries(list) {
    const urls = new Map();
    for (const entry of this.#entries) URL.revokeObjectURL(entry.url);
    this.#entries = list.map(({ time, image }) => {
      // Long frames repeat the same image over several grid steps
      if (!urls.has(image)) urls.set(image, URL.createObjectURL(image));
      return { time, url: urls.get(image) };
    });
    this.#schedule();
  }

  /**
   * @param {number} time
   * @param {Blob} image
   */
  #add(time, image) {
    const entry = { time, url: URL.createObjectURL(image) };
    const at = this.#indexAfter(time);
    this.#entries.splice(at, 0, entry);
    this.#schedule();
  }

  /** First entry index with entry.time > time */
  #indexAfter(time) {
    let low = 0;
    let high = this.#entries.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (this.#entries[mid].time <= time) low = mid + 1;
      else high = mid;
    }
    return low;
  }

  #nearest(time) {
    const at = this.#indexAfter(time);
    const before = this.#entries[at - 1];
    const after = this.#entries[at];
    if (!before) return after || null;
    if (!after) return before;
    return time - before.time <= after.time - time ? before : after;
  }

  #schedule() {
    if (!this.#frame) this.#frame = requestAnimationFrame(() => this.#draw());
  }

  /**
   * The thumbnail for a tile: the first one at or after its time inside its scene, else the
   * closest one, so a tile shows its own scene and not the end of the one before
   * @param {number} time
   * @param {number} end - where the scene ends
   */
  #entryFor(time, end) {
    const at = this.#indexAfter(time - 1e-6);
    const after = this.#entries[at];

    return after && after.time < end ? after : this.#nearest(time);
  }

  /**
   * Tiles between two positions: each scene from its cut, in steps of the thumbnail width,
   * cut short at the next scene
   * @param {number} from - px
   * @param {number} to - px
   * @param {number} width - of a thumbnail, px
   * @param {number} totalWidth - px
   */
  *#tiles(from, to, width, totalWidth) {
    /** @type {number[]} scene starts in px, dropping those too close to the previous one */
    const starts = [0];

    for (const cut of this.#cuts) {
      const x = getPosXFromTime(cut);
      if (x - starts[starts.length - 1] >= MIN_TILE && totalWidth - x >= MIN_TILE) starts.push(x);
    }

    for (let scene = 0; scene < starts.length; scene++) {
      const start = starts[scene];
      const end = scene + 1 < starts.length ? starts[scene + 1] : totalWidth;

      if (end <= from) continue;
      if (start >= to) return;

      const endTime = getTimeFromPosX(end);
      const first = Math.max(0, Math.floor((from - start) / width));

      for (let left = start + first * width; left < end && left < to; left += width) {
        yield { left, width: Math.min(width, end - left), time: getTimeFromPosX(left), endTime };
      }
    }
  }

  #draw() {
    this.#frame = 0;
    const width = this.#width;
    const totalWidth = getPosXFromTime(this.#duration);
    const span = getTimeFromPosX(width) - getTimeFromPosX(0);
    const to = Math.min(totalWidth, this.#posX + this.$parent.clientWidth + width);
    const visible = new Set();
    const missing = [];
    this.$node.style.width = `${totalWidth}px`;

    for (const tile of this.#tiles(Math.max(0, this.#posX - width), to, width, totalWidth)) {
      if (visible.size >= MAX_SLOTS) break;

      const time = Math.min(this.#duration, Math.max(0, tile.time));
      const key = `${Math.round(tile.left)}:${Math.round(tile.width)}`;
      const slot = this.#slot(key, tile.left, tile.width);
      const entry = this.#entryFor(time, tile.endTime);
      visible.add(key);

      if (entry && slot.url !== entry.url) {
        slot.img.src = entry.url;
        slot.url = entry.url;
      }
      slot.img.hidden = !entry;

      if (!entry || Math.abs(entry.time - time) > span / 2) missing.push(time);
    }

    for (const [key, slot] of this.#slots) {
      if (!visible.has(key)) {
        slot.li.remove();
        this.#slots.delete(key);
      }
    }

    this.#onMissing(missing);
  }

  /**
   * @param {string} key
   * @param {number} left - px
   * @param {number} width - px
   */
  #slot(key, left, width) {
    let slot = this.#slots.get(key);
    if (!slot) {
      const li = document.createElement('li');
      li.className = 'thumbs__tile';
      li.style.cssText = `left:${left}px;width:${width}px;height:${THUMB_HEIGHT}px`;
      const img = document.createElement('img');
      img.alt = '';
      img.draggable = false;
      li.appendChild(img);
      this.$node.appendChild(li);
      slot = { li, img, url: null };
      this.#slots.set(key, slot);
    }
    return slot;
  }

  onDestroy() {
    this.#disposeCuts();
    this.clear();
    if (this.#frame) cancelAnimationFrame(this.#frame);
    this.#resize.disconnect();
    this.#$container.removeEventListener('pointermove', this.#handleHover);
    this.#$container.removeEventListener('pointerleave', this.#hidePreview);
    this.#preview?.el.remove();
    this.#preview = null;
    this.#$container.remove();
  }
}
