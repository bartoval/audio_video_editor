import { CANVAS_UP_BOUND, TIMELINE_SCALES } from '../../../../config/ui';
import { getFrames, getTimeFromPosX } from '../../../../lib';
import scaleManager from '../../../../services/ScaleManager';
import SnappingService from '../../../../services/SnappingService';
import { playbackStore } from '../../../../store';
import RulerView from './RulerView';
import ScrubberView from './ScrubberView';

/** Widest the timeline gets, px: it bounds the deepest zoom */
const MAX_WIDTH = CANVAS_UP_BOUND * 5;

/**
 * The default zoom, else the first one the timeline allows
 * @param {number[]} scaleList
 */
const defaultZoomIndex = scaleList => Math.max(0, scaleList.indexOf(TIMELINE_SCALES.DEFAULT));

/** Orchestrates ruler and scrubber components, and the timeline zoom (ScaleManager) */
export default class RulerController {
  #rulerView = null;
  #scrubberView = null;
  #onMove = null;
  #onStart = null;
  #onStop = null;
  /** Playback ran when the scrubber drag started: it resumes after */
  #wasPlaying = false;

  /**
   * @param {HTMLElement} $parent
   * @param {{ lineArea: HTMLElement, onMove?: (time: number) => void, onStart?: () => void,
   *   onStop?: () => void }} callbacks - lineArea: the playhead line runs down its height
   */
  constructor($parent, callbacks) {
    this.#onMove = callbacks.onMove || (() => {});
    this.#onStart = callbacks.onStart || (() => {});
    this.#onStop = callbacks.onStop || (() => {});

    this.#rulerView = new RulerView($parent, {
      onClick: posX => this.#handleRulerClick(posX)
    });
    this.#scrubberView = new ScrubberView($parent, this.#rulerView, {
      lineArea: callbacks.lineArea,
      onMove: time => this.#onMove(time),
      onDragStart: () => this.#handleDragStart(),
      onDragEnd: time => this.#handleDragEnd(time),
      snap: (posX, visibleRange) => SnappingService.snap(posX, { visibleRange })
    });
  }

  #handleDragStart() {
    // Ask the player: a pause elsewhere (space, transport) does not reach the timeline
    this.#wasPlaying = playbackStore.getState().isPlaying;
    this.#onStop();
  }

  #handleDragEnd(time) {
    this.#onMove(time);

    if (this.#wasPlaying) {
      this.#onStart();
    }
  }

  #handleRulerClick(posX) {
    this.#onStop();
    this.#scrubberView.moveTo(posX, false);
    this.#onMove(getTimeFromPosX(posX));
  }

  /**
   * Set the zoom levels for a timeline of `duration` and draw it at the default one
   * @param {number} duration - seconds
   */
  init(duration) {
    scaleManager.init({
      duration,
      availableScales: TIMELINE_SCALES.ALL,
      maxWidth: MAX_WIDTH,
      viewportWidth: this.#rulerView.getWidth()
    });

    const scaleList = scaleManager.getScaleList();
    this.#rulerView.init(
      duration,
      scaleManager.setInitialScale(scaleList[defaultZoomIndex(scaleList)])
    );
    this.#scrubberView.init();
  }

  resize() {
    this.#scrubberView.resize();
  }

  /** The width the timeline shows, px: the zoom's limits follow it */
  getViewportWidth() {
    return this.#rulerView.getWidth();
  }

  /** @param {number} scale - seconds per pixel; ScaleManager keeps it within its limits */
  zoomContinuous(scale) {
    if (this.getDuration() > 0) {
      this.#rulerView.setScale(scaleManager.setScale(scale));
    }
    this.#scrubberView.zoom();

    return true;
  }

  moveTo(posX, moveAll = true) {
    if (isNaN(posX) || posX < 0) {
      throw new Error('wrong input: posX is ' + posX);
    }

    return this.#scrubberView.moveTo(posX, moveAll);
  }

  /**
   * Scroll the view so it starts at posX; the playhead keeps its time, even out of sight
   * @param {number} posX - pixels from the timeline start
   */
  scrollTo(posX) {
    const playheadPosX = this.#scrubberView.getAbsolutePosX();

    // The ruler is placed by the centre of the view
    this.#rulerView.moveTo(Math.max(0, posX) + this.#rulerView.getWidth() / 2);
    this.#scrubberView.moveTo(playheadPosX, false);

    return true;
  }

  updateFrame() {
    return this.#scrubberView.updateFrame(getFrames().preciseFrame);
  }

  getRange() {
    return this.#rulerView.getRange();
  }

  getMaxWidth() {
    return this.#rulerView.getMaxWidth();
  }

  getDuration() {
    return this.#rulerView.getDuration();
  }

  setDuration(duration) {
    this.#rulerView.setDuration(duration);
  }

  getPosX() {
    return this.#rulerView.getPosX();
  }

  getAbsolutePosX() {
    return this.#scrubberView.getAbsolutePosX();
  }

  /** The playhead's place in the view, px from its left; the middle when out of sight */
  getPlayheadPlace() {
    return this.#scrubberView.getPlace();
  }

  showLoopRegion(startTime, endTime) {
    this.#rulerView.showLoopRegion(startTime, endTime);
  }

  hideLoopRegion() {
    this.#rulerView.hideLoopRegion();
  }

  destroy() {
    this.#scrubberView?.destroy();
    this.#rulerView?.destroy();
    scaleManager.reset();
    this.#onMove = null;
    this.#onStart = null;
    this.#onStop = null;
  }
}
