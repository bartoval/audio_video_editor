// @ts-check

import { ZonePresenter } from '../../../core/zones';
import TrackView from './TrackView';
import StretchInfoOverlay from './controllers/StretchInfoOverlay';
import SuperZoomController from './controllers/SuperZoomController';
import MoveHandle from './views/MoveHandle';
import ResizeHandles from './views/ResizeHandles';
import FadeHandles from './views/FadeHandles';
import DragCoordinator, { MoveDragStrategy, ResizeDragStrategy } from './DragStrategy';
import { createWaveform } from '../../../../ui';
import * as EventService from '../../../../services/EventService';
import audioEngine from '../../../../services/audioEngine';
import { EVENT } from '../../../../config/constants';
import { project, selectors } from '../../../../project';
import { clipMix } from '../../../../project/mix';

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
  /** Whether the engine hears the clip as shown, not as the project has it */
  #heard = false;
  /** @type {{ read: () => { gate: number, compressor: number, deesser: number } | null } | null} */
  #reductionTap = null;
  /** The clip's audio in the engine: what it plays, for drawing */
  #audio;
  /** @type {import('../../../../lib/audio/engine/types').ClipStatus | null} */
  #audioStatus = null;
  /** @type {() => void} */
  #unsubscribeAudio;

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

    this.#audio = audioEngine.source(clip.id);
    this.#audioStatus = this.#audio.status();
    this.#unsubscribeAudio = audioEngine.status.subscribe(() => this.#followAudio());

    const $content = this.view.getContent();
    const controllerConfig = { id: clip.id, panValue: clip.pan };

    // The clip's audio, redrawn by the component on zoom and resize
    this.waveform = createWaveform({ source: this.#audio.waveform });
    this.view.getRoot().append(this.waveform.el);
    this.resizeHandles = new ResizeHandles(controllerConfig, $content);
    this.moveHandle = new MoveHandle(controllerConfig, $content);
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

    this.superZoomController = new SuperZoomController($content, this.#audio.waveform, () => ({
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
    audioEngine.setPreview(this.#clip.id, clipMix({ ...this.#shown, eq }));
    this.#heard = true;
  }

  /**
   * Hear only the frequencies around a band of the clip's EQ, or everything again (null)
   * @param {import('../../../../project/eq').EqBand | null} band
   */
  listen(band) {
    audioEngine.listen(this.#clip.id, band);
  }

  /**
   * The level of what the clip plays now at each frequency, after its EQ; null when silent
   * @param {number[]} frequencies - Hz
   */
  spectrum(frequencies) {
    return audioEngine.tap(this.#clip.id, 'spectrum').read(frequencies);
  }

  /**
   * What the clip's gate, compressor and de-esser take away now, dB; null until it is tapped.
   * One tap is kept: each read says what changed since the one before.
   */
  reduction() {
    this.#reductionTap ??= audioEngine.tap(this.#clip.id, 'reduction');
    return this.#reductionTap.read();
  }

  /** The clip's loudness now (ADR 024); null until it is tapped */
  loudness() {
    return audioEngine.tap(this.#clip.id, 'loudness').read();
  }

  /** The clip's audio, for the Inspector: its waveform and its state */
  getAudio() {
    return this.#audio;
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

    if (clip.label !== previous.label) {
      this.set('label', clip.label);
    }

    if (clip.muted !== previous.muted || force) {
      this.view.setMuted?.(clip.muted);
    }

    this.fadeHandles?.setFadeIn(clip.fadeIn);
    this.fadeHandles?.setFadeOut(clip.fadeOut);
    this.fadeHandles?.setCurves(clip.fadeInCurve, clip.fadeOutCurve);

    // The project's clip reaches the engine through the mix; a preview is laid over it
    if (clip !== this.#clip) {
      audioEngine.setPreview(this.#clip.id, clipMix(clip));
      this.#heard = true;
    } else if (this.#heard) {
      audioEngine.setPreview(this.#clip.id, null);
      this.#heard = false;
    }

    this.zoom();
    // Others showing this clip (the Inspector) follow it
    EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: this });
  }

  /** The engine's state of the clip's audio changed: a skeleton while it is rendered again */
  #followAudio() {
    const status = this.#audio.status();
    const before = this.#audioStatus;

    if (!status || status === before) {
      return;
    }

    this.#audioStatus = status;

    // The first audio is drawn as it loads; a new one (stretch, pitch) shows a skeleton
    if (status.state === 'loading' && status.version > 0) {
      this.setWaveformLoading(true);
    } else if (status.state === 'ready' && status.version !== before?.version) {
      // Drawn again even the first time: a read before the file was found got silence
      this.refreshWaveform();

      if (before && before.version > 0) {
        EventService.emitLocal(EVENT.CLIP_AUDIO_CHANGED, { clip: this });
      }
    } else if (status.state !== 'loading') {
      this.setWaveformLoading(false);
    }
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

  setContainerCallbacks(callbacks) {
    if (callbacks.getTimeFromClientX && this.superZoomController) {
      this.superZoomController.setTimeCalculator(callbacks.getTimeFromClientX);
    }
  }

  clean() {
    this.#unsubscribeAudio?.();
    this.resizeHandles = null;
    this.moveHandle = null;
    this.fadeHandles?.destroy();
    this.fadeHandles = null;
    this.waveform?.destroy();
    this.waveform = null;
    this.superZoomController?.destroy();
    this.superZoomController = null;

    return Promise.resolve(true);
  }
}
