import ErrorHandler from '../../../../services/ErrorHandler';
import uiStore from '../../../../store/uiStore';
import * as EventService from '../../../../services/EventService';
import { EVENT, NOTIFY_TYPE } from '../../../../config/constants';
import InspectorView from './InspectorView';
import { project } from '../../../../project';
import ClipPreview from './ClipPreview';
import { EqPresenter } from '../eq';
import { batch, computed, effect, fromStore, signal } from '../../../../lib/signal';
import { playbackStore } from '../../../../store';
import { audioRecord } from '../../../../services/local/LocalMedia';
import { getUuid } from '../../../../services/workspace';
import { formatDuration } from '../../../../lib';

/** @typedef {import('../../../../project/model').Clip} Clip */

const FADE_FIELDS = ['fadeIn', 'fadeOut', 'fadeInCurve', 'fadeOutCurve'];

/**
 * The commands that keep a draft: stretch before the fades, which fit the clip's new length
 * @param {Partial<Clip>} draft
 */
const draftCommands = ({ pitch, stretch, gain, pan, eq, ...rest }) => {
  const fades = Object.fromEntries(
    FADE_FIELDS.filter(field => field in rest).map(field => [field, rest[field]])
  );

  return [
    stretch !== undefined && { type: 'clip.setStretch', stretch },
    pitch !== undefined && { type: 'clip.setPitch', pitch },
    gain !== undefined && { type: 'clip.setGain', gain },
    pan !== undefined && { type: 'clip.setPan', pan },
    eq !== undefined && { type: 'clip.setEq', eq },
    Object.keys(fades).length > 0 && { type: 'clip.setFades', ...fades }
  ].filter(Boolean);
};

/** Orchestrates Inspector state, store subscriptions and playback */
export default class InspectorPresenter {
  #view = null;
  /** The selected clip's EQ */
  #eq = null;
  #isOpen = false;
  #selectedZone = null;
  /**
   * @type {Partial<Clip>} changes heard and seen on the clip but not in the project yet:
   * Apply changes keeps them in one undo step, Cancel drops them
   */
  #draft = {};
  /** The selected clip and its EQ with the draft over it: the EQ follows them */
  /** @type {import('../../../../lib/signal').Signal<string | null>} */
  #shownClipId = signal(/** @type {string | null} */ (null));
  /** @type {import('../../../../lib/signal').Signal<import('../../../../project/eq').Eq | null>} */
  #shownEq = signal(/** @type {import('../../../../project/eq').Eq | null} */ (null));
  /** @type {Array<() => void>} */
  #disposers = [];
  /** File names of library audio, by id: read once, for the clip's source */
  /** @type {Map<string, string>} */
  #fileNames = new Map();
  #unsubscribeTab = null;
  #unsubscribeClipAudio = null;
  /** The clip audio the waveform shows (its buffer promise, replaced on every edit) */
  #shownAudio = null;
  #preview = new ClipPreview({
    onTime: time => this.#view?.setWaveformProgress(time),
    onEnd: () => this.#view?.setPlayState(false)
  });

  constructor($parent) {
    this.#view = new InspectorView($parent, {
      onClose: () => this.close(),
      onPitchPreview: value => this.#handlePitchPreview(value),
      onPitchChange: value => this.#handlePitchChange(value),
      onSpeedChange: value => this.#handleSpeedChange(value),
      onGainPreview: value => this.#change({ gain: Number(value) / 100 }),
      onGainChange: value => this.#change({ gain: Number(value) / 100 }),
      onPanPreview: value => this.#change({ pan: Number(value) / 100 }),
      onPanChange: value => this.#change({ pan: Number(value) / 100 }),
      onFadeChange: fades => this.#change(fades),
      onPlayClick: () => this.#handlePlayClick(),
      onApply: () => this.#apply(),
      onCancel: () => this.#discard(),
      onSeek: time => this.#preview.seek(time)
    });
    const timelinePlaying = fromStore(playbackStore, () => playbackStore.getState().isPlaying);
    this.#eq = new EqPresenter(this.#view.getEqContainer(), {
      clipId: this.#shownClipId,
      eq: this.#shownEq,
      playing: computed(() => this.#preview.playing.get() || timelinePlaying.get()),
      // A band being dragged is heard at once; letting go puts the EQ in the draft
      onHear: eq => {
        this.#selectedZone?.hearEq?.(eq);
        this.#preview.setEq(eq);
      },
      onChange: eq => this.#change({ eq }),
      onListen: band => {
        this.#selectedZone?.listen?.(band);
        this.#preview.listen(band);
      },
      // What plays now: the preview, else the clip on the timeline
      readSpectrum: frequencies =>
        this.#preview.spectrum(frequencies) ?? this.#selectedZone?.spectrum?.(frequencies) ?? null
    });
    // The preview plays the EQ the Inspector shows
    this.#disposers.push(effect(() => this.#preview.setEq(this.#shownEq.get())));
    // The clip changed (a command, undo) or its new audio is ready (pitch, speed)
    this.#unsubscribeClipAudio = EventService.on(EVENT.CLIP_AUDIO_CHANGED, ({ clip }) => {
      if (clip === this.#selectedZone) {
        this.#updateView();
      }
    });
    this.#unsubscribeTab = EventService.on(EVENT.SIDE_PANEL_TAB, ({ tab }) => {
      if (tab === 'inspector' && !this.#isOpen) {
        this.open();
      } else if (tab !== 'inspector' && this.#isOpen) {
        this.close();
      }
    });
  }

  toggle() {
    if (this.#isOpen) {
      this.close();
    } else {
      this.open();
    }
  }

  open() {
    this.#isOpen = true;
    this.#view?.open();
    EventService.emitLocal(EVENT.INSPECTOR_VISIBILITY, { isOpen: true });
  }

  close() {
    this.#discard();
    this.#isOpen = false;
    this.#view?.close();
    this.#stopPreview();
    EventService.emitLocal(EVENT.INSPECTOR_VISIBILITY, { isOpen: false });
  }

  isOpen() {
    return this.#isOpen;
  }

  set(tracksContainer) {
    const previousZone = this.#selectedZone;
    const nextZone = tracksContainer?.getSelected?.() ?? null;

    // Another clip: the draft of this one is dropped
    if (nextZone !== previousZone) {
      this.#discard();
    }

    if (!tracksContainer) {
      this.#selectedZone = null;
    } else {
      this.#selectedZone = tracksContainer.getSelected?.() ?? null;
    }

    if (previousZone !== this.#selectedZone) {
      // A band heard alone on the clip left: it plays whole again
      previousZone?.listen?.(null);
      this.#preview.setAudio(this.#selectedZone?.blob ?? null);
      this.#view?.setPlayState(false);
      this.#view?.setWaveformSource(this.#selectedZone?.blob?.waveformSource?.() ?? null);
    }

    this.#updateView();
  }

  destroy() {
    this.#disposers.forEach(dispose => dispose());
    this.#eq?.destroy();
    this.#eq = null;
    this.#unsubscribeTab?.();
    this.#unsubscribeClipAudio?.();
    this.#preview.destroy();
    this.#view?.destroy();
    this.#view = null;
  }

  #handlePitchPreview(value) {
    this.#view?.setPitchValue(value);
  }

  /**
   * A change heard and seen on the clip, kept only by Apply changes
   * @param {Partial<Clip>} fields
   */
  #change(fields) {
    const zone = this.#selectedZone;

    if (!zone) {
      return;
    }

    this.#draft = { ...this.#draft, ...fields };
    zone.preview(fields);
    this.#updateView();
  }

  #handlePitchChange(value) {
    this.#change({ pitch: Number(value) });
    // The clip's audio is rendered again: preview the new one from the start
    this.#stopPreview();
  }

  #handleSpeedChange(value) {
    const speed = Number(value) / 100;

    this.#change({ stretch: speed > 0 ? 1 / speed : 1 });
    this.#stopPreview();
  }

  /** The draft into the project, one undo step; a refused one stays, to change or cancel */
  #apply() {
    const zone = this.#selectedZone;
    const commands = draftCommands(this.#draft);

    if (!zone || commands.length === 0) {
      return;
    }

    const clipId = zone.getId();
    const result = project.transaction('Edit clip', () =>
      commands.forEach(command => project.execute({ ...command, clipId }))
    );

    if (!result.ok) {
      uiStore.actions.pushToast({ type: NOTIFY_TYPE.WARNING, msg: result.error });

      return;
    }

    this.#draft = {};
    zone.revert();
    this.#updateView();
  }

  /** The clip back as the project has it */
  #discard() {
    if (Object.keys(this.#draft).length === 0) {
      return;
    }

    const changedAudio = 'pitch' in this.#draft || 'stretch' in this.#draft;
    this.#draft = {};
    this.#selectedZone?.revert();
    if (changedAudio) this.#stopPreview();
    this.#updateView();
  }

  async #handlePlayClick() {
    if (!this.#selectedZone) {
      return;
    }

    if (this.#preview.isPlaying()) {
      this.#preview.pause();
      this.#view?.setPlayState(false);

      return;
    }

    try {
      if (await this.#preview.play()) {
        this.#view?.setPlayState(true);
      }
    } catch (error) {
      ErrorHandler.handle(error);
    }
  }

  /**
   * Where the clip plays from: its library file and the part of it, "song.wav · 00:10–00:20".
   * The file's name is read once; until then only the part shows.
   * @param {any} zone
   */
  #sourceOf(zone) {
    const clip = zone.getClip?.();
    if (!clip) return '';

    const part = `${formatDuration(clip.source.start)}–${formatDuration(clip.source.end)}`;
    const name = this.#fileNames.get(clip.audioId);

    if (name === undefined) {
      this.#fileNames.set(clip.audioId, '');
      audioRecord(getUuid(), clip.audioId)
        .then(record => {
          const { filename, name: title } = record?.metadata ?? {};
          this.#fileNames.set(clip.audioId, filename ?? title ?? clip.audioId);
          if (this.#selectedZone === zone) this.#updateView();
        })
        .catch(() => this.#fileNames.set(clip.audioId, clip.audioId));
    }

    return name ? `${name} · ${part}` : part;
  }

  #stopPreview() {
    this.#preview.stop();
    this.#view?.setPlayState(false);
    this.#view?.setWaveformProgress(0);
  }

  #updateView() {
    const zone = this.#selectedZone;

    if (!zone) {
      this.#shownAudio = null;
      this.#view?.setState({
        hasSelection: false,
        pitch: 0,
        speed: 100,
        gain: 100,
        pan: 0,
        fades: null,
        trackInfo: null
      });
      batch(() => {
        this.#shownClipId.set(null);
        this.#shownEq.set(null);
      });

      return;
    }

    // The project's values, with the draft over them
    const draft = this.#draft;
    const stretch = draft.stretch ?? zone.getSpeed?.() ?? 1;
    const fades = { ...zone.getFades?.() };
    FADE_FIELDS.filter(field => field in draft).forEach(field => (fades[field] = draft[field]));

    this.#view?.setState({
      hasSelection: true,
      hasDraft: Object.keys(draft).length > 0,
      clip: { name: zone.getLabel?.() ?? '', source: this.#sourceOf(zone) },
      pitch: draft.pitch ?? zone.getPitch?.() ?? 0,
      speed: Math.round((1 / (stretch || 1)) * 100),
      gain: Math.round((draft.gain ?? zone.getGain?.() ?? 1) * 100),
      pan: Math.round((draft.pan ?? zone.getPan?.() ?? 0) * 100),
      fades,
      trackInfo: {
        label: zone.getLabel?.() ?? 'Unknown',
        duration: zone.getDuration?.() ?? 0,
        start: zone.getStart?.() ?? 0,
        end: zone.getEnd?.() ?? 0
      }
    });

    this.#view?.setWaveformDuration(zone.getDuration?.() ?? 0);

    // Signals: the EQ changes only if these do
    batch(() => {
      this.#shownClipId.set(zone.getId?.() ?? null);
      this.#shownEq.set('eq' in draft ? (draft.eq ?? null) : (zone.getClip?.()?.eq ?? null));
    });
    this.#preview.setMix({
      gain: draft.gain ?? zone.getGain?.() ?? 1,
      pan: draft.pan ?? zone.getPan?.() ?? 0
    });

    // A stretch or pitch replaces the clip's audio: draw the new one
    const audio = zone.blob?.buffer?.get?.() ?? null;

    if (audio !== this.#shownAudio) {
      this.#shownAudio = audio;
      this.#view?.refreshWaveform();
    }
  }
}
