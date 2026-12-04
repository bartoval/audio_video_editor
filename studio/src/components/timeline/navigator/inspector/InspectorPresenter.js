import ErrorHandler from '../../../../services/ErrorHandler';
import uiStore from '../../../../store/uiStore';
import * as EventService from '../../../../services/EventService';
import { EVENT, LABEL, NOTIFY_TYPE } from '../../../../config/constants';
import InspectorView from './InspectorView';
import { project, selectors } from '../../../../project';
import { clipHue } from '../../../../ui';
import ClipPreview from './ClipPreview';
import { EqPresenter } from '../eq';
import { DynamicsPresenter } from '../dynamics';
import { batch, computed, effect, fromStore, signal, untracked } from '../../../../lib/signal';
import audioEngine from '../../../../services/audioEngine';
import { MASTER } from '../../../../project/mix';
import { dbToGain, gainToDb } from './volume';
import { playbackStore } from '../../../../store';
import { audioRecord } from '../../../../services/local/LocalMedia';
import { getUuid } from '../../../../services/workspace';
import { formatDuration } from '../../../../lib';
import { DEFAULT_FADE_CURVE } from '../../../../project/fades';

/**
 * @typedef {import('../../../../project/model').Clip} Clip
 * @typedef {import('../dynamics/dynamicsRows').Slots} Slots
 * @typedef {import('../dynamics/dynamicsRows').Reduction} Reduction
 * @typedef {import('../../../../lib/audio/engine/types').CompareStatus} CompareStatus
 */

/**
 * Match loudness's line for a compared clip: which version is turned down, or why none is
 * @param {CompareStatus['loudness']} loudness
 */
const matchText = ({ state, down, db }) => {
  if (state === 'pending') return LABEL.INSPECTOR_MATCH_PENDING;
  if (state === 'silent') return LABEL.INSPECTOR_MATCH_SILENT;
  if (state === 'failed') return LABEL.INSPECTOR_MATCH_FAILED;
  if (state !== 'ready') return '';
  return down ? LABEL.INSPECTOR_MATCH(down, db) : LABEL.INSPECTOR_MATCH_SAME;
};

const FADE_FIELDS = ['fadeIn', 'fadeOut', 'fadeInCurve', 'fadeOutCurve'];

/** A clip without dynamics */
/** @type {Slots} */
const NO_SLOTS = Object.freeze({ gate: null, compressor: null, deesser: null });

/** What a reduction meter keeps of the last frame: it falls back, so a peak can be read */
const FALL = 0.9;

/**
 * The reduction to show: what was read now, or what was shown falling back, the deeper
 * @param {Reduction | null} shown
 * @param {Reduction} read
 * @returns {Reduction}
 */
const fall = (shown, read) => ({
  gate: Math.min(read.gate, (shown?.gate ?? 0) * FALL),
  compressor: Math.min(read.compressor, (shown?.compressor ?? 0) * FALL),
  deesser: Math.min(read.deesser, (shown?.deesser ?? 0) * FALL)
});

/**
 * A clip's dynamics slots: the project's, or the draft's over them
 * @param {Partial<Clip> | null | undefined} clip
 * @param {Partial<Clip>} [draft]
 * @returns {Slots}
 */
const slotsOf = (clip, draft = {}) => ({
  gate: 'gate' in draft ? (draft.gate ?? null) : (clip?.gate ?? null),
  compressor: 'compressor' in draft ? (draft.compressor ?? null) : (clip?.compressor ?? null),
  deesser: 'deesser' in draft ? (draft.deesser ?? null) : (clip?.deesser ?? null)
});

/**
 * The commands that keep a draft: stretch before the fades, which fit the clip's new length
 * @param {Partial<Clip>} draft
 */
const draftCommands = ({ pitch, stretch, gain, pan, eq, gate, compressor, deesser, ...rest }) => {
  const fades = Object.fromEntries(
    FADE_FIELDS.filter(field => field in rest).map(field => [field, rest[field]])
  );

  return [
    stretch !== undefined && { type: 'clip.setStretch', stretch },
    pitch !== undefined && { type: 'clip.setPitch', pitch },
    gain !== undefined && { type: 'clip.setGain', gain },
    pan !== undefined && { type: 'clip.setPan', pan },
    eq !== undefined && { type: 'clip.setEq', eq },
    gate !== undefined && { type: 'clip.setGate', gate },
    compressor !== undefined && { type: 'clip.setCompressor', compressor },
    deesser !== undefined && { type: 'clip.setDeesser', deesser },
    Object.keys(fades).length > 0 && { type: 'clip.setFades', ...fades }
  ].filter(Boolean);
};

/**
 * Two values of a clip field are the same: plain data, as the project keeps it
 * @param {unknown} a
 * @param {unknown} b
 */
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Which of the Inspector's fields the draft changes: a value not the project's. Moved and
 * brought back is no change.
 * @param {any} zone - the selected clip
 * @param {Partial<Clip>} draft
 * @returns {Record<string, boolean>}
 */
const changedFields = (zone, draft) => {
  const fades = zone.getFades?.() ?? {};
  const committed = {
    pitch: zone.getPitch?.() ?? 0,
    stretch: zone.getSpeed?.() ?? 1,
    gain: zone.getGain?.() ?? 1,
    pan: zone.getPan?.() ?? 0,
    eq: zone.getClip?.()?.eq ?? null,
    ...slotsOf(zone.getClip?.()),
    // A clip without a fade's curve plays the smooth one
    fadeIn: fades.fadeIn ?? 0,
    fadeOut: fades.fadeOut ?? 0,
    fadeInCurve: fades.fadeInCurve ?? DEFAULT_FADE_CURVE,
    fadeOutCurve: fades.fadeOutCurve ?? DEFAULT_FADE_CURVE
  };
  const differs = (/** @type {string} */ field) =>
    field in draft && !same(draft[field], committed[field]);

  return {
    pitch: differs('pitch'),
    speed: differs('stretch'),
    gain: differs('gain'),
    fadeIn: differs('fadeIn') || differs('fadeInCurve'),
    fadeOut: differs('fadeOut') || differs('fadeOutCurve'),
    eq: differs('eq'),
    gate: differs('gate'),
    compressor: differs('compressor'),
    deesser: differs('deesser'),
    pan: differs('pan')
  };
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
  /**
   * @type {'before' | 'after'} what is heard of the clip: as the project has it, or with the
   * draft. From the first change the engine plays both, in sync (ADR 017 §3); the draft stays,
   * and a change goes back to After.
   */
  #hearing = 'after';
  /** The selected clip and its EQ with the draft over it: the EQ follows them */
  /** @type {import('../../../../lib/signal').Signal<string | null>} */
  #shownClipId = signal(/** @type {string | null} */ (null));
  /** @type {import('../../../../lib/signal').Signal<import('../../../../project/eq').Eq | null>} */
  #shownEq = signal(/** @type {import('../../../../project/eq').Eq | null} */ (null));
  /** The draft's EQ is not the project's: its slot shows a dot */
  #eqChanged = signal(false);
  /** The selected clip's gate, compressor and de-esser: the draft's over the project's */
  /** @type {import('../../../../lib/signal').Signal<Slots>} */
  #shownSlots = signal(NO_SLOTS);
  /** @type {import('../../../../lib/signal').Signal<Slots>} */
  #committedSlots = signal(NO_SLOTS);
  /** What the clip's dynamics take away now, dB; null while nothing plays */
  /** @type {import('../../../../lib/signal').Signal<Reduction | null>} */
  #reduction = signal(/** @type {Reduction | null} */ (null));
  #dynamics = null;
  /** The master's loudness, read with the clip's for the Output's Level */
  /** @type {{ read: () => { momentary: number | null } | null } | null} */
  #masterLoudness = null;
  #frame = 0;
  /** @type {(() => void) | null} */
  #disposeMeters = null;
  /** File names of library audio, by id: read once, for the clip's source */
  /** @type {Map<string, string>} */
  #fileNames = new Map();
  #unsubscribeTab = null;
  #unsubscribeClipAudio = null;
  #unsubscribeEngine = null;
  /** Which audio of the clip the waveform shows: its version in the engine */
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
      onGainPreview: value => this.#change({ gain: dbToGain(Number(value)) }),
      onGainChange: value => this.#change({ gain: dbToGain(Number(value)) }),
      onPanPreview: value => this.#change({ pan: Number(value) / 100 }),
      onPanChange: value => this.#change({ pan: Number(value) / 100 }),
      onFadeChange: fades => this.#change(fades),
      onPlayClick: () => this.#handlePlayClick(),
      onApply: () => this.#apply(),
      onCancel: () => this.#discard(),
      onSeek: time => this.#preview.seek(time),
      onHear: side => this.#hear(side)
    });
    const timelinePlaying = fromStore(playbackStore, () => playbackStore.getState().isPlaying);
    const playing = computed(() => this.#preview.playing.get() || timelinePlaying.get());
    this.#eq = new EqPresenter(this.#view.getEqContainer(), {
      clipId: this.#shownClipId,
      eq: this.#shownEq,
      changed: this.#eqChanged,
      playing,
      // A band being dragged is heard at once, on the timeline and in the preview; letting
      // go puts the EQ in the draft
      onHear: eq => this.#selectedZone?.hearEq?.(eq),
      onChange: eq => this.#change({ eq }),
      onListen: band => this.#selectedZone?.listen?.(band),
      // What plays now: the preview, else the clip on the timeline
      readSpectrum: frequencies => this.#selectedZone?.spectrum?.(frequencies) ?? null
    });
    this.#dynamics = new DynamicsPresenter(this.#view.getDynamicsContainers(), {
      clipId: this.#shownClipId,
      slots: this.#shownSlots,
      committed: this.#committedSlots,
      reduction: this.#reduction,
      onChange: (type, value) => this.#change({ [type]: value })
    });
    // The meters are read only while the clip can be heard: the mixer taps one clip at a time
    this.#disposeMeters = effect(() => {
      const on = playing.get() && this.#shownClipId.get() !== null;
      cancelAnimationFrame(this.#frame);
      untracked(() => {
        this.#reduction.set(null);
        if (on) this.#readMeters();
        else this.#view?.setLevel(null);
      });
    });
    // The clip changed (a command, undo) or its new audio is ready (pitch, speed)
    this.#unsubscribeClipAudio = EventService.on(EVENT.CLIP_AUDIO_CHANGED, ({ clip }) => {
      if (clip === this.#selectedZone) {
        this.#updateView();
      }
    });
    // Before and After are compared by the engine: its Match loudness shows under the header
    this.#unsubscribeEngine = audioEngine.status.subscribe(({ compare }) => {
      const shown = compare && compare.clipId === this.#selectedZone?.getId?.();
      this.#view?.setMatch(shown ? matchText(compare.loudness) : '');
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
      this.#preview.setClip(this.#selectedZone?.getId?.() ?? null);
      this.#view?.setPlayState(false);
      this.#view?.setWaveformSource(this.#selectedZone?.getAudio?.()?.waveform ?? null);
    }

    this.#updateView();
  }

  destroy() {
    this.#disposeMeters?.();
    cancelAnimationFrame(this.#frame);
    this.#eq?.destroy();
    this.#eq = null;
    this.#dynamics?.destroy();
    this.#dynamics = null;
    this.#unsubscribeTab?.();
    this.#unsubscribeClipAudio?.();
    this.#unsubscribeEngine?.();
    this.#preview.destroy();
    this.#view?.destroy();
    this.#view = null;
  }

  /** The selected clip's reduction and level, and the master's, once a frame */
  #readMeters = () => {
    const zone = this.#selectedZone;
    const read = zone?.reduction?.() ?? null;
    if (read) this.#reduction.set(fall(this.#reduction.peek(), read));
    this.#masterLoudness ??= audioEngine.tap(MASTER, 'loudness');
    this.#view?.setLevel({
      clip: zone?.loudness?.()?.momentary ?? null,
      master: this.#masterLoudness.read()?.momentary ?? null
    });
    this.#frame = requestAnimationFrame(this.#readMeters);
  };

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
    // After: the clip with its draft, compared with it as applied
    zone.preview(fields);
    audioEngine.compare(zone.getId());

    if (this.#hearing === 'before') {
      this.#hearing = 'after';
      audioEngine.hear('after');
    }

    this.#updateView();
  }

  /**
   * Hear the clip as the project has it (before) or with the draft (after), to compare: the
   * engine swaps them where they play
   * @param {'before' | 'after'} side
   */
  #hear(side) {
    if (!this.#selectedZone || side === this.#hearing) {
      return;
    }

    this.#hearing = side;
    audioEngine.hear(side);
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
    this.#hearing = 'after';
    zone.revert();
    audioEngine.compare(null);
    this.#updateView();
  }

  /** The clip back as the project has it */
  #discard() {
    if (Object.keys(this.#draft).length === 0) {
      return;
    }

    const changedAudio = 'pitch' in this.#draft || 'stretch' in this.#draft;
    this.#draft = {};
    this.#hearing = 'after';
    this.#selectedZone?.revert();
    audioEngine.compare(null);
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
        gain: 0,
        pan: 0,
        fades: null,
        duration: 0
      });
      batch(() => {
        this.#shownClipId.set(null);
        this.#shownEq.set(null);
        this.#eqChanged.set(false);
        this.#shownSlots.set(NO_SLOTS);
        this.#committedSlots.set(NO_SLOTS);
      });

      return;
    }

    // The project's values, with the draft over them
    const draft = this.#draft;
    const stretch = draft.stretch ?? zone.getSpeed?.() ?? 1;
    const fades = { ...zone.getFades?.() };
    FADE_FIELDS.filter(field => field in draft).forEach(field => (fades[field] = draft[field]));
    const changed = changedFields(zone, draft);
    const committedSlots = slotsOf(zone.getClip?.());
    const slots = slotsOf(zone.getClip?.(), draft);

    this.#view?.setState({
      hasSelection: true,
      changed,
      changes: Object.values(changed).filter(Boolean).length,
      hearing: this.#hearing,
      clip: { name: zone.getLabel?.() ?? '', source: this.#sourceOf(zone) },
      pitch: draft.pitch ?? zone.getPitch?.() ?? 0,
      speed: Math.round((1 / (stretch || 1)) * 100),
      gain: gainToDb(draft.gain ?? zone.getGain?.() ?? 1),
      pan: Math.round((draft.pan ?? zone.getPan?.() ?? 0) * 100),
      fades,
      duration: zone.getDuration?.() ?? 0
    });

    this.#view?.setWaveformDuration(zone.getDuration?.() ?? 0);
    this.#view?.setClipHue(
      clipHue(selectors.rowIndex(project.getProject(), zone.getClip?.()?.rowId))
    );

    // Signals: the EQ changes only if these do
    batch(() => {
      this.#shownClipId.set(zone.getId?.() ?? null);
      this.#shownEq.set('eq' in draft ? (draft.eq ?? null) : (zone.getClip?.()?.eq ?? null));
      this.#eqChanged.set(changed.eq);
      this.#shownSlots.set(slots);
      this.#committedSlots.set(committedSlots);
    });
    this.#view?.setCompressorPlace(slots.compressor?.place ?? 'afterEq');
    // A stretch or pitch replaces the clip's audio: draw the new one
    const audio = zone.getAudio?.()?.status()?.version ?? null;

    if (audio !== this.#shownAudio) {
      this.#shownAudio = audio;
      this.#view?.refreshWaveform();
    }
  }
}
