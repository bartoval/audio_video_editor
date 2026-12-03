// @ts-check

import { Audio } from '../../../../lib';
import { ZonePresenter } from '../../../core/zones';
import TrackView from './TrackView';
import CutZoneController from './controllers/CutZoneController';
import StretchInfoOverlay from './controllers/StretchInfoOverlay';
import SuperZoomController from './controllers/SuperZoomController';
import MoveHandle from './views/MoveHandle';
import ResizeHandles from './views/ResizeHandles';
import FadeHandles from './views/FadeHandles';
import { fadesToVolumeData } from '../../../../project/fades';
import DragCoordinator, { MoveDragStrategy, ResizeDragStrategy } from './DragStrategy';
import { createWaveform } from '../../../../ui';
import * as EventService from '../../../../services/EventService';
import BufferLoader from '../../../../services/local/BufferLoader';
import { EVENT } from '../../../../config/constants';
import { project, selectors } from '../../../../project';

/** Clips read their audio from this device */
const audioLoader = new BufferLoader();

/** @typedef {import('../../../../project/model').Clip} Clip */

const { clipDuration } = selectors;

/** @param {Clip} clip */
const fadesOf = ({ fadeIn, fadeOut, fadeInCurve, fadeOutCurve }) => ({
  fadeIn,
  fadeOut,
  fadeInCurve,
  fadeOutCurve
});

/**
 * TrackPresenter - a clip of the project on the timeline (ADR 008)
 *
 * It shows a clip and plays it: `update()` brings the view and the audio in line with
 * the clip in the project store. It changes nothing itself: handles and drags preview
 * on screen and send a command when they are released.
 */
export default class TrackPresenter extends ZonePresenter {
  /** @type {Clip} the clip as the project has it */
  #clip;
  /** @type {Partial<Clip>} fields shown over the project's clip, not kept yet (the Inspector's draft) */
  #preview = {};
  /** @type {Clip} the clip as it is shown and heard: the project's, with the preview over it */
  #shown;

  /**
   * @param {Clip} clip
   * @param {HTMLElement} $parent - the clip's row
   */
  constructor(clip, $parent) {
    const config = {
      id: clip.id,
      groupId: clip.rowId,
      label: clip.label,
      startTime: clip.start,
      durationTime: clipDuration(clip)
    };

    super(config, $parent, { view: new TrackView($parent, config) });
    this.#clip = clip;
    this.#shown = clip;

    this.blob = new Audio({
      id: clip.id,
      idTrack: clip.audioId,
      sourceStart: clip.source.start,
      sourceEnd: clip.source.end,
      stretchFactor: clip.stretch,
      pitch: clip.pitch,
      startTime: clip.start,
      panValue: clip.pan,
      volumeData: fadesToVolumeData(fadesOf(clip), clipDuration(clip)),
      eq: clip.eq ?? null,
      loader: audioLoader
    });
    this.blob.setGain(clip.muted ? 0 : clip.gain);

    const $content = this.view.getContent();
    const controllerConfig = { id: clip.id, panValue: clip.pan };

    // The clip's audio, redrawn by the component on zoom and resize
    this.waveform = createWaveform({ source: this.blob.waveformSource() });
    this.view.getRoot().append(this.waveform.el);
    this.resizeHandles = new ResizeHandles(controllerConfig, $content);
    this.moveHandle = new MoveHandle(controllerConfig, $content);
    this.cutZone = new CutZoneController(controllerConfig, $content);
    this.fadeHandles = new FadeHandles(
      { id: clip.id, duration: clipDuration(clip), ...fadesOf(clip) },
      $content,
      {
        onFadeChange: ({ fadeIn, fadeOut }) =>
          this.#send({ type: 'clip.setFades', clipId: clip.id, fadeIn, fadeOut })
      }
    );
    this.stretchOverlay = new StretchInfoOverlay(
      { originalDuration: this.getSourceDuration() },
      $content
    );

    this.superZoomController = new SuperZoomController($content, this.blob, () => ({
      startTime: this.getStart(),
      duration: this.getDuration()
    }));

    this.dragCoordinator = new DragCoordinator([
      new MoveDragStrategy(this),
      new ResizeDragStrategy(this, this.stretchOverlay)
    ]);
    this.view.setMuted?.(clip.muted);
    this.zoom();
  }

  /** @returns {Clip} the clip as the project has it */
  getClip() {
    return this.#clip;
  }

  /**
   * Bring the view and the audio in line with the clip in the project
   * @param {Clip} clip
   * @param {{ force?: boolean }} [options] - force: also undo a preview (a drag the
   *   project refused)
   */
  update(clip, { force = false } = {}) {
    if (clip === this.#clip && !force) {
      return;
    }

    this.#clip = clip;
    this.#show({ force });
  }

  /**
   * Hear an EQ on the clip for a moment (a band being dragged), until the draft or the
   * project gives it another
   * @param {import('../../../../project/eq').Eq | null} eq
   */
  hearEq(eq) {
    this.blob.setEq(eq);
  }

  /**
   * Hear only the frequencies around a band of the clip's EQ, or everything again (null)
   * @param {import('../../../../project/eq').EqBand | null} band
   */
  listen(band) {
    this.blob.listen(band);
  }

  /**
   * The level of what the clip plays now at each frequency, after its EQ; null when silent
   * @param {number[]} frequencies - Hz
   */
  spectrum(frequencies) {
    return this.blob.spectrum(frequencies);
  }

  /**
   * Show and play the clip with these fields, without changing the project: the Inspector's
   * draft. revert() takes the preview away.
   * @param {Partial<Clip>} fields
   */
  preview(fields) {
    this.#preview = { ...this.#preview, ...fields };
    this.#show();
  }

  /** Put the clip back as the project has it: a preview dropped, or a drag the project refused */
  revert() {
    this.#preview = {};
    this.#show({ force: true });
  }

  /**
   * Bring the view and the audio in line with the project's clip and the preview over it
   * @param {{ force?: boolean }} [options] - force: set everything again
   */
  #show({ force = false } = {}) {
    const previous = this.#shown;
    const clip = Object.keys(this.#preview).length
      ? { ...this.#clip, ...this.#preview }
      : this.#clip;
    this.#shown = clip;
    const duration = clipDuration(clip);

    this.set('groupId', clip.rowId);
    this.setStart(clip.start);
    this.setDuration(duration);
    this.blob.resize(clip.start, duration);

    if (clip.label !== previous.label) {
      this.set('label', clip.label);
    }

    if (clip.muted !== previous.muted || clip.gain !== previous.gain || force) {
      this.blob.setGain(clip.muted ? 0 : clip.gain);
      this.view.setMuted?.(clip.muted);
    }

    if (clip.pan !== previous.pan || force) {
      this.blob.setPanValue(clip.pan);
    }

    if (clip.eq !== previous.eq || force) {
      this.blob.setEq(clip.eq ?? null);
    }

    this.fadeHandles?.setFadeIn(clip.fadeIn);
    this.fadeHandles?.setFadeOut(clip.fadeOut);
    this.fadeHandles?.setCurves(clip.fadeInCurve, clip.fadeOutCurve);
    this.blob.setVolumeData(fadesToVolumeData(fadesOf(clip), duration));

    if (clip.stretch !== previous.stretch || clip.pitch !== previous.pitch) {
      this.#render();
    }

    this.zoom();
    // Others showing this clip (the Inspector) follow it
    EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: this });
  }

  /** The audio at the shown stretch and pitch: a stored render, or a new one */
  #render() {
    const { stretch, pitch } = this.#shown;

    this.setWaveformLoading(true);
    this.blob
      .stretchBuffer(stretch, pitch)
      .then(applied => {
        // A newer stretch is on its way: let that one update the clip
        if (applied === false || !this.blob) {
          return;
        }

        this.blob.setDuration(this.getDuration());
        this.refreshWaveform();
        EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: this });
      })
      .catch(error => {
        console.error('[Track] Stretch error:', error);
        this.setWaveformLoading(false);
      });
  }

  /**
   * Send a command for this clip; if the project refuses it, drop the preview
   * @param {import('../../../../project/commands/helpers').Command} command
   */
  #send(command) {
    const result = project.execute(command);

    if (!result.ok) {
      console.warn('[Track]', result.error);
      this.update(this.#clip, { force: true });
    }

    return result;
  }

  /**
   * The stretch an edge drag reached: one undo step, with the new start when the left
   * edge moved
   * @param {number} stretch
   */
  commitStretch(stretch) {
    const clipId = this.#clip.id;
    const start = this.getStart();
    const result = project.transaction('Stretch clip', () => {
      project.execute({ type: 'clip.setStretch', clipId, stretch });

      if (Math.abs(start - this.#clip.start) > 1e-9) {
        project.execute({ type: 'clip.move', clipId, start });
      }
    });

    if (!result.ok) {
      console.warn('[Track]', result.error);
      this.update(this.#clip, { force: true });
    }

    return result;
  }

  select() {
    this.moveHandle.show();
    this.resizeHandles.show();
    this.view.select();

    return true;
  }

  deselect() {
    if (!this.getIsDragging()) {
      this.moveHandle.hide();
      this.resizeHandles.hide();
    }

    this.view.deselect();

    return true;
  }

  zoom() {
    super.zoom();

    const width = this.getWidth();
    const duration = this.getDuration();
    this.fadeHandles?.updateLayout(width, duration);
    // The model knows the length before the audio has loaded
    this.waveform?.setRange(0, duration);
  }

  /** Skeleton while the clip's audio is rendered again (stretch, pitch) */
  setWaveformLoading(isLoading) {
    this.waveform?.setLoading(isLoading);
  }

  /** The clip's audio changed: draw the new one */
  refreshWaveform() {
    this.setWaveformLoading(false);
    this.waveform?.refresh();
  }

  dragStart(operation, posX = 0) {
    this.model.startDrag(operation, posX);
    this.dragCoordinator.start();

    return true;
  }

  drag(posX, posY = 0) {
    const boundedPosX = Math.max(0, posX);
    this.dragCoordinator.drag(boundedPosX, posY);
  }

  dragStop() {
    this.dragCoordinator.dragEnd();
    this.model.stopDrag();

    return true;
  }

  /** Length of the clip's region of its library audio, unstretched */
  getSourceDuration() {
    return this.#clip.source.end - this.#clip.source.start;
  }

  getSpeed() {
    return this.#clip.stretch;
  }

  getPitch() {
    return this.#clip.pitch;
  }

  getGain() {
    return this.#clip.gain;
  }

  getPan() {
    return this.#clip.pan;
  }

  /** @returns {import('../../../../project/fades').Fades} */
  getFades() {
    return fadesOf(this.#clip);
  }

  isMuted() {
    return this.#clip.muted;
  }

  getLabel() {
    return this.#clip.label;
  }

  getAudioId() {
    return this.#clip.audioId;
  }

  showCutZone(startTime, duration) {
    this.cutZone.show(startTime, duration);

    return true;
  }

  hideCutZone() {
    this.cutZone.hide();

    return true;
  }

  updateCutZone(startTime, duration) {
    this.cutZone.update(startTime, duration);

    return true;
  }

  setContainerCallbacks(callbacks) {
    if (callbacks.getTimeFromClientX && this.superZoomController) {
      this.superZoomController.setTimeCalculator(callbacks.getTimeFromClientX);
    }
  }

  clean() {
    if (!this.blob) {
      return Promise.resolve(true);
    }

    return this.blob.releaseResources().then(() => {
      this.blob = null;
      this.resizeHandles = null;
      this.moveHandle = null;
      this.cutZone = null;
      this.fadeHandles?.destroy();
      this.fadeHandles = null;
      this.waveform?.destroy();
      this.waveform = null;
      this.superZoomController?.destroy();
      this.superZoomController = null;

      return true;
    });
  }
}
