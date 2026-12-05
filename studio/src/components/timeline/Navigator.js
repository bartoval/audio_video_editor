// @ts-check

import Mediator from '../Mediator';
import PlaybackController from '../../services/PlaybackController';
import { getPosXFromTime, getTimeFromPosX, scaleChanged, scalesEqual } from '../../lib';
import { fromStore } from '../../lib/signal';
import { EVENT } from '../../config/constants';
import { RulerController } from './navigator/ruler';
import { Inspector } from './navigator/inspector';
import { MarkerController } from './navigator/markers';
import Tracks from './navigator/tracks/TracksController';
import { Thumbs } from './navigator/thumbs';
import { Minimap } from './navigator/minimap';
import TimeTooltip from './navigator/TimeTooltip';
import { ClipToolbarPresenter } from './navigator/clipToolbar';
import { createNavigatorView } from './view/createNavigatorView';
import * as EventService from '../../services/EventService';
import { playbackStore, uiStore } from '../../store';
import { registerNavigatorShortcuts } from './navigator/registerNavigatorShortcuts';
import scaleManager from '../../services/ScaleManager';
import SnappingService from '../../services/SnappingService';
import * as SuperZoomService from '../../services/SuperZoomService';

const ZOOM_STEP_PX = 200;

/**
 * The timeline: ruler and playhead, markers, video thumbnails, clips, minimap, and the
 * Inspector of the selected clip. It keeps them in step with each other and with playback.
 */
export default class Navigator {
  #duration = 0;
  #inspector = null;
  #timeTooltip = null;
  /** @type {ReturnType<typeof createNavigatorView>} */
  #view;
  #unsubscribeAddTracks = null;
  #unsubscribePlaceStems = null;
  #unsubscribeRemoveTrack = null;
  #unsubscribeMarkerPrevious = null;
  #unsubscribeMarkerNext = null;
  #unsubscribeLoopToggle = null;
  #unsubscribeScenes = null;
  /** @type {ClipToolbarPresenter | null} */
  #clipToolbar = null;
  #cleanupShortcuts = null;
  /** @type {ResizeObserver | null} */
  #sizeObserver = null;

  /**
   * @param {HTMLElement} $parent
   * @param {{ inspectorPane: HTMLElement }} options - inspectorPane: where the Inspector goes
   */
  constructor($parent, { inspectorPane }) {
    this.#view = createNavigatorView($parent, {
      snap: fromStore(uiStore, () => uiStore.getState().snapEnabled),
      superZoom: fromStore(uiStore, () => uiStore.getState().superZoomEnabled),
      onSnapToggle: () => SnappingService.setEnabled(!SnappingService.isEnabled()),
      onSuperZoomToggle: () => SuperZoomService.toggle(),
      onZoom: action => {
        if (action === 'in') this.zoomIn();
        else if (action === 'out') this.zoomOut();
        else this.zoomToFit();
      },
      onWheelZoom: delta => this.#applyScale(() => scaleManager.zoomByDelta(delta)),
      onHover: hover => this.#showTooltip(hover),
      fillLanes: area => this.#createLanes(area)
    });
    this.#clipToolbar = new ClipToolbarPresenter(this.#view.dock);
    this.#inspector = new Inspector(inspectorPane);
    this.#createMinimap();
    this.#subscribe();
  }

  /** @param {{ nav: HTMLElement, timeline: HTMLElement }} area */
  #createLanes({ nav, timeline }) {
    // The lanes follow their own width, whatever room the layout gives them
    this.#sizeObserver = new ResizeObserver(() => this.resize());
    this.#sizeObserver.observe(nav);
    this.#timeTooltip = new TimeTooltip();
    this.thumbs = new Thumbs(nav);

    this.ruler = new RulerController(nav, {
      lineArea: timeline,
      onMove: time => {
        const rulerPosX = this.ruler.getPosX();
        this.thumbs.moveTo(rulerPosX) && this.tracks.moveTo(rulerPosX);
        this.#updateMinimap();
        PlaybackController.moveFromNavigator(time);
      },
      onStart: () => PlaybackController.play(),
      onStop: () => PlaybackController.pause()
    });

    this.markers = new MarkerController(nav, {
      onMove: ({ time }) => {
        let posX = getPosXFromTime(time);
        this.ruler.moveTo(posX);
        posX = this.ruler.getPosX();

        this.thumbs.moveTo(posX);
        this.tracks.moveTo(posX);
        this.markers.moveTo(posX);
        this.#updateMinimap();

        PlaybackController.moveFromNavigator(time);
      },
      onScrubberMove: ({ time }) => {
        const posX = getPosXFromTime(time);
        this.ruler.moveTo(posX, false);
        PlaybackController.moveFromNavigator(time);
      },
      // The project's markers changed (a command, undo, a load)
      onChange: () => {
        this.#updateLoopIfActive();
        this.minimap?.renderMarkers(this.markers.getMarkers());
      },
      onSelect: marker => {
        PlaybackController.moveFromNavigator(marker.time);
      }
    });

    this.tracks = new Tracks(nav, {
      onMove: (posX, moveAll = true) => {
        const time = getTimeFromPosX(posX);
        this.ruler.moveTo(posX, moveAll);
        moveAll &&
          this.thumbs.moveTo(this.ruler.getPosX()) &&
          this.tracks.moveTo(this.ruler.getPosX());
        this.#updateMinimap();
        PlaybackController.moveFromNavigator(time);
      },
      onSetMenu: zones => this.#inspector.set(zones),
      onRevealSelection: () => {
        if (!this.#inspector.isOpen()) {
          this.#inspector.open();
        }
      },
      onTracksChange: () => this.#updateMinimap()
    });
  }

  #createMinimap() {
    this.minimap = new Minimap(this.#view.minimap, {
      // A click on the minimap: the playhead goes there, in the middle of the view
      onNavigate: time => {
        const middle = getTimeFromPosX(this.ruler.getRange().width / 2);
        this.#moveInView(time, Math.max(0, time - middle));
      },
      // Dragging the minimap carries the playhead with the view, at its place on screen (the
      // middle, if it was out of sight): the next seek goes on from where the view is
      onScroll: viewStart => {
        const place = getTimeFromPosX(this.ruler.getPlayheadPlace());
        this.#moveInView(Math.min(viewStart + place, this.#duration), viewStart);
      },
      onZoom: ({ startTime, endTime, visibleDuration, resizeEdge }) => {
        this.#handleMinimapZoom(startTime, endTime, visibleDuration, resizeEdge);
      }
    });
  }

  #subscribe() {
    Mediator.registerNavigator(this);

    this.#cleanupShortcuts = registerNavigatorShortcuts({
      inspector: this.#inspector,
      markers: this.markers,
      tracks: this.tracks,
      scrollBy: fraction => this.minimap.scrollBy(fraction),
      onLoopToggle: () => this.#handleLoopToggle(),
      zoom: { in: () => this.zoomIn(), out: () => this.zoomOut(), fit: () => this.zoomToFit() }
    });
    this.#unsubscribeAddTracks = EventService.on(EVENT.TIMELINE_ADD_TRACKS, tracks =>
      this.addTracksToTimeline(tracks)
    );
    this.#unsubscribePlaceStems = EventService.on(EVENT.TIMELINE_PLACE_STEMS, ({ of, stems }) =>
      this.tracks.placeStems(of, stems)
    );
    this.#unsubscribeRemoveTrack = EventService.on(EVENT.LIBRARY_REMOVED, payload => {
      const id = payload?.id;
      if (!id) return;
      this.removeTracksByLibraryId(id);
    });
    this.#unsubscribeMarkerPrevious = EventService.on(EVENT.MARKER_PREVIOUS, () => {
      this.markers.goToPrevious(playbackStore.getState().time);
    });
    this.#unsubscribeMarkerNext = EventService.on(EVENT.MARKER_NEXT, () => {
      this.markers.goToNext(playbackStore.getState().time);
    });
    this.#unsubscribeLoopToggle = EventService.on(EVENT.LOOP_TOGGLE, () => {
      this.#handleLoopToggle();
    });
    this.#unsubscribeScenes = EventService.on(EVENT.SCENE_DETECTION_READY, ({ scenes }) =>
      this.markers.setScenes(scenes)
    );
  }

  /** Initialize the navigator at a length; it draws the project open in the project store */
  async init(duration) {
    if (isNaN(duration) || duration <= 0) {
      throw new Error('wrong duration: ' + duration);
    }

    this.#duration = duration;
    this.ruler.init(duration);
    this.thumbs.init(duration);
    this.minimap.init(duration);

    // moveTo after minimap is initialized so #updateMinimap works correctly
    this.moveTo(0);

    // The project is open in the project store (Mediator): draw it and follow it
    this.markers.init(this.ruler);
    await this.tracks.init(this.ruler);

    this.#updateMinimap();

    return true;
  }

  /** Update position from async event */
  moveTo(time) {
    let posX = getPosXFromTime(time);

    this.ruler.moveTo(posX);
    posX = this.ruler.getPosX();

    this.thumbs.moveTo(posX);
    this.markers.moveTo(posX);
    this.tracks.moveTo(posX);

    if (this.minimap && this.#duration > 0) {
      this.#updateMinimap();
    }

    return true;
  }

  /** Scroll the view to start at time, leaving the playhead where it is */
  scrollTo(time) {
    this.ruler.scrollTo(getPosXFromTime(time));

    const posX = this.ruler.getPosX();
    this.thumbs.moveTo(posX);
    this.markers.moveTo(posX);
    this.tracks.moveTo(posX);
    this.#updateMinimap();

    return true;
  }

  /** Update position during playback: the ruler turns its pages, the rest follows it */
  updateFrame(time) {
    if (!(time >= 0)) {
      throw new Error(`wrong input: time is ${time}`);
    }

    this.ruler.updateFrame();
    const posX = this.ruler.getPosX();

    this.markers.updateFrame(posX);
    this.tracks.updateFrame(posX);
    this.minimap.updatePlayhead(time);

    return true;
  }

  /**
   * The lanes changed width: the zoom's limits follow it (a whole timeline in view stays whole)
   * and every lane redraws, the playhead keeping its time
   */
  resize() {
    this.ruler?.resize();
    if (!this.ruler || !scaleManager.isInitialized()) return;

    const time = getTimeFromPosX(this.ruler.getAbsolutePosX());
    if (scaleManager.setViewportWidth(this.ruler.getViewportWidth())) this.#redrawAt(time);
  }

  updateDuration(newDuration) {
    if (newDuration === this.#duration) {
      return;
    }

    // The playhead's time, read with the scale in use before the change
    const time = getTimeFromPosX(this.ruler.getAbsolutePosX());

    this.#duration = newDuration;
    // The zoom limits follow the length and may move the scale: every lane redraws with it,
    // or pixels and times disagree (a drag on the minimap jumped)
    scaleManager.setDuration(newDuration);
    this.ruler.setDuration(newDuration);
    this.ruler.zoomContinuous(scaleManager.getScale());
    this.ruler.moveTo(getPosXFromTime(Math.min(time, newDuration)));
    this.markers.zoom();
    this.tracks.zoom();
    this.thumbs.zoom(this.ruler.getMaxWidth(), this.ruler.getPosX());
    this.minimap.setDuration(newDuration);
    this.minimap.zoom();
    this.#updateMinimap();
  }

  /** Add tracks from audio library to timeline */
  addTracksToTimeline(audioTracks) {
    if (!audioTracks || audioTracks.length === 0) {
      return;
    }

    this.tracks.addFromLibrary(audioTracks, { start: 0 });
  }

  /** Set thumbnails loading state */
  setThumbsLoading(isLoading) {
    this.thumbs.setLoading(isLoading);
  }

  /** Remove tracks that reference a missing library audio */
  async removeTracksByLibraryId(idTrack) {
    if (!this.tracks) return 0;

    const removed = await this.tracks.removeByTrackId(idTrack);

    if (removed > 0) {
      this.#inspector.set(null);
    }

    return removed;
  }

  destroy() {
    this.#sizeObserver?.disconnect();
    this.#cleanupShortcuts?.();
    this.#unsubscribeAddTracks?.();
    this.#unsubscribePlaceStems?.();
    this.#unsubscribeRemoveTrack?.();
    this.#unsubscribeMarkerPrevious?.();
    this.#unsubscribeMarkerNext?.();
    this.#unsubscribeLoopToggle?.();
    this.#unsubscribeScenes?.();
    this.#clipToolbar?.destroy();
    this.#clipToolbar = null;

    this.tracks?.destroy();
    this.thumbs?.destroy();
    this.markers?.destroy();
    this.minimap?.destroy();
    this.ruler?.destroy();
    this.#inspector?.destroy();
    this.#timeTooltip?.destroy();
    this.#view.destroy();
  }

  /** One button press or key press: about two wheel notches (~22%) */
  zoomIn() {
    this.#applyScale(() => scaleManager.zoomByDelta(-ZOOM_STEP_PX));
  }

  zoomOut() {
    this.#applyScale(() => scaleManager.zoomByDelta(ZOOM_STEP_PX));
  }

  /** Whole timeline in view, ending after its last clip again (edits only lengthen it) */
  zoomToFit() {
    Mediator.fitTimelineToClips();
    this.#applyScale(() => scaleManager.setScale(scaleManager.getLimits().max));
  }

  /**
   * The single zoom path for wheel, buttons and shortcuts: change the scale, keep the
   * playhead's time in place, then redraw every lane.
   * @param {() => number} changeScale - applies the new scale and returns it
   */
  #applyScale(changeScale) {
    if (!scaleManager.isInitialized()) {
      return;
    }

    const time = getTimeFromPosX(this.ruler.getAbsolutePosX());
    const previousScale = scaleManager.getScale();
    const newScale = changeScale();

    if (scalesEqual(newScale, previousScale)) {
      return;
    }

    this.#redrawAt(time);

    PlaybackController.pause();
  }

  /**
   * Every lane at the scale in use, the playhead at `time`
   * @param {number} time - seconds
   */
  #redrawAt(time) {
    this.ruler.zoomContinuous(scaleManager.getScale());
    this.ruler.moveTo(getPosXFromTime(time));
    this.markers.zoom();
    this.tracks.zoom();
    this.thumbs.zoom(this.ruler.getMaxWidth(), this.ruler.getPosX());
    this.minimap.zoom();
    this.#updateMinimap();
  }

  /**
   * Zoom from the minimap handles (or Alt/Shift + wheel on it): the dragged edge moves, the
   * other stays where it was. Only the view scrolls; the playhead keeps its time.
   */
  /**
   * The playhead to a time and the view to start at another; playback pauses there
   * @param {number} time
   * @param {number} viewStart
   */
  #moveInView(time, viewStart) {
    this.scrollTo(viewStart);
    this.ruler.moveTo(getPosXFromTime(time), false);
    this.#updateMinimap();
    PlaybackController.moveFromNavigator(time);
    PlaybackController.pause();
  }

  #handleMinimapZoom(startTime, endTime, visibleDuration, resizeEdge) {
    const viewWidth = this.ruler.getRange().width;
    const playheadTime = getTimeFromPosX(this.ruler.getAbsolutePosX());
    const previousScale = scaleManager.getScale();
    const scale = scaleManager.setScale(visibleDuration / viewWidth);

    if (!scaleChanged(scale, previousScale)) {
      // At a zoom limit: put the minimap back on what the timeline shows
      this.#updateMinimap();

      return;
    }

    this.ruler.zoomContinuous(scale);
    this.ruler.moveTo(getPosXFromTime(playheadTime), false);
    this.markers.zoom();
    this.tracks.zoom();
    this.thumbs.zoom(this.ruler.getMaxWidth(), this.ruler.getPosX());

    const shown = viewWidth * scale;
    this.scrollTo(resizeEdge === 'left' ? Math.max(0, endTime - shown) : startTime);
    PlaybackController.pause();
  }

  #handleLoopToggle() {
    const state = playbackStore.getState();
    const isLoopEnabled = !state.isLoopEnabled;

    playbackStore.actions.toggleLoop();

    if (isLoopEnabled) {
      const bounds = this.markers.getLoopBounds();

      if (bounds) {
        playbackStore.actions.setTimeSlice(bounds);
        this.ruler.showLoopRegion(bounds.start, bounds.end);
      } else {
        playbackStore.actions.setLoopEnabled(false);
        console.warn('[Navigator] Loop requires at least 2 markers');
      }
    } else {
      playbackStore.actions.resetTimeSlice();
      this.ruler.hideLoopRegion();
    }
  }

  #updateLoopIfActive() {
    const state = playbackStore.getState();

    if (state.isLoopEnabled) {
      const bounds = this.markers.getLoopBounds();

      if (bounds) {
        playbackStore.actions.setTimeSlice(bounds);
        this.ruler.showLoopRegion(bounds.start, bounds.end);
      } else {
        playbackStore.actions.setLoopEnabled(false);
        playbackStore.actions.resetTimeSlice();
        this.ruler.hideLoopRegion();
      }
    }
  }

  #updateMinimap() {
    const range = this.ruler.getRange();
    const rulerPosX = this.ruler.getPosX();
    const viewportStartTime = getTimeFromPosX(rulerPosX);
    const viewportEndTime = getTimeFromPosX(rulerPosX + range.width);

    this.minimap.updateViewport(viewportStartTime, Math.min(viewportEndTime, this.#duration));
    this.minimap.updatePlayhead(playbackStore.getState().time);
  }

  /** @param {import('./view/createNavigatorView').NavigatorHover | null} hover */
  #showTooltip(hover) {
    if (!hover) {
      this.#timeTooltip.hide();

      return;
    }

    const { x, clientX, clientY, zoneId, clipBottom } = hover;
    // Left of the first second the pointer is on the margin: time 0
    const time = getTimeFromPosX(Math.max(0, x + this.ruler.getPosX()));
    const track = zoneId ? this.tracks.getChild(zoneId) : null;

    if (track) {
      this.#timeTooltip.showTrack(track, time, clientX, clientY, clipBottom);
    } else {
      this.#timeTooltip.showTime(time, clientX, clientY);
    }
  }
}
