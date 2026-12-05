import ErrorHandler from '../../../../services/ErrorHandler';
import uiStore from '../../../../store/uiStore';
import * as EventService from '../../../../services/EventService';
import { EVENT, LABEL, NOTIFY_TYPE } from '../../../../config/constants';
import InspectorView from './InspectorView';
import { project, selectors } from '../../../../project';
import { createEq } from '../../../../project/eq';
import { restingSlot } from '../../../../project/dynamics';
import { clipHue } from '../../../../ui';
import ClipPreview from './ClipPreview';
import { EqPresenter } from '../eq';
import { DynamicsPresenter } from '../dynamics';
import { batch, computed, effect, fromStore, signal, untracked } from '../../../../lib/signal';
import audioEngine from '../../../../services/audioEngine';
import { MASTER } from '../../../../project/mix';
import { busesOf } from '../../../../project/buses';
import { CLIP_FIELDS } from './clipFields';
import { playbackStore } from '../../../../store';
import { audioRecord } from '../../../../services/local/LocalMedia';
import { getUuid } from '../../../../services/workspace';
import { formatDb, formatTime } from '../../../../lib';

/**
 * @typedef {import('../../../../project/model').Clip} Clip
 * @typedef {import('../dynamics/dynamicsRows').Slots} Slots
 * @typedef {import('../dynamics/dynamicsRows').Reduction} Reduction
 * @typedef {import('../../../../lib/audio/engine/types').CompareStatus} CompareStatus
 * @typedef {import('./clipFields').ClipField} ClipField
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
  return down ? LABEL.INSPECTOR_MATCH(down, formatDb(db)) : LABEL.INSPECTOR_MATCH_SAME;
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
 * A clip's dynamics slots
 * @param {Clip | null} clip
 * @returns {Slots}
 */
const slotsOf = clip =>
  clip ? { gate: clip.gate, compressor: clip.compressor, deesser: clip.deesser } : NO_SLOTS;

/**
 * The commands that keep a draft: stretch before the fades, which fit the clip's new length
 * @param {Partial<Clip>} draft
 */
const draftCommands = ({
  pitch,
  stretch,
  gain,
  pan,
  output,
  eq,
  gate,
  compressor,
  deesser,
  ...rest
}) => {
  const fades = Object.fromEntries(
    FADE_FIELDS.filter(field => field in rest).map(field => [field, rest[field]])
  );

  return [
    stretch !== undefined && { type: 'clip.setStretch', stretch },
    pitch !== undefined && { type: 'clip.setPitch', pitch },
    gain !== undefined && { type: 'clip.setGain', gain },
    pan !== undefined && { type: 'clip.setPan', pan },
    output !== undefined && { type: 'clip.setOutput', output },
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

/** What the Inspector shows for an effect the clip does not have: what it plays as nothing */
const RESTING = {
  eq: createEq,
  gate: () => restingSlot('gate'),
  compressor: () => restingSlot('compressor'),
  deesser: () => restingSlot('deesser')
};

/** A setting as heard: an effect the clip does not have is its resting one */
const heard = (/** @type {string} */ field, /** @type {unknown} */ value) =>
  value ?? RESTING[/** @type {keyof typeof RESTING} */ (field)]?.() ?? value;

/**
 * Which of the Inspector's settings the draft changes: a value not the project's. Moved and
 * brought back is no change, nor an effect turned on and off again.
 * @param {Clip} clip - as the project has it
 * @param {Partial<Clip>} draft
 * @returns {Record<string, boolean>}
 */
const changedFields = (clip, draft) => {
  const differs = (/** @type {keyof Clip} */ field) =>
    field in draft && !same(heard(field, draft[field]), heard(field, clip[field]));

  return {
    pitch: differs('pitch'),
    speed: differs('stretch'),
    gain: differs('gain'),
    pan: differs('pan'),
    output: differs('output'),
    fadeIn: differs('fadeIn') || differs('fadeInCurve'),
    fadeOut: differs('fadeOut') || differs('fadeOutCurve'),
    eq: differs('eq'),
    gate: differs('gate'),
    compressor: differs('compressor'),
    deesser: differs('deesser')
  };
};

/**
 * The Inspector of the selected clip: its settings over a draft (ADR 008), heard on the clip at
 * once and kept by Apply changes in one undo step; Before and After compared by the engine
 * (ADR 017 §3). The selected clip comes from the tracks; its values from the project.
 */
export default class InspectorPresenter {
  #view = null;
  /** The selected clip's EQ */
  #eq = null;
  #dynamics = null;
  #isOpen = false;
  /** The selected clip on the timeline: it shows and plays the draft */
  #zone = null;
  /** The selected clip's audio in the engine: its waveform, and its version */
  /** @type {{ waveform: any, status: () => { version: unknown } } | null} */
  #source = null;
  /** What its dynamics take away: one tap, so each read follows the one before */
  /** @type {{ read: () => Reduction | null } | null} */
  #reductionTap = null;
  /** @type {import('../../../../lib/signal').Signal<Clip | null>} the clip as the project has it */
  #clip = signal(/** @type {Clip | null} */ (null));
  /**
   * @type {import('../../../../lib/signal').Signal<Partial<Clip>>} changes heard and seen on the
   * clip but not in the project yet: Apply changes keeps them in one undo step, Cancel drops them
   */
  #draft = signal(/** @type {Partial<Clip>} */ ({}));
  /** The clip shown: the draft over the project's */
  #shown = computed(() => {
    const clip = this.#clip.get();
    return clip && { ...clip, ...this.#draft.get() };
  });
  #changed = computed(() => {
    const clip = this.#clip.get();
    return clip ? changedFields(clip, this.#draft.get()) : {};
  });
  /**
   * What is heard of the clip: as the project has it, or with the draft. From the first change
   * the engine plays both, in sync (ADR 017 §3); a change goes back to After.
   */
  #hearing = signal(/** @type {'before' | 'after'} */ ('after'));
  /** Match loudness while comparing: session state, never in the project */
  #match = signal(true);
  #matchText = signal('');
  /** File names of library audio, by id: read once, for the clip's source */
  #fileNames = signal(/** @type {Map<string, string>} */ (new Map()));
  /** The clip's audio in the engine: a stretch or pitch replaces it */
  #waveform = signal(/** @type {any} */ (null));
  #audioVersion = signal(/** @type {unknown} */ (null));
  /** What the clip's dynamics take away now, dB; null while nothing plays */
  #reduction = signal(/** @type {Reduction | null} */ (null));
  /** The loudness now, LUFS: the clip's and the master's; null while nothing plays */
  #level = signal(/** @type {{ clip: number | null, master: number | null } | null} */ (null));
  /** The master's loudness, read with the clip's */
  /** @type {{ read: () => { momentary: number | null } | null } | null} */
  #masterLoudness = null;
  #frame = 0;
  #progress = signal(0);
  /** @type {import('../../../../lib/signal').ReadonlySignal<number>} */
  #heardAt;
  #preview = new ClipPreview({
    onTime: time => this.#progress.set(time),
    onEnd: () => this.#progress.set(0)
  });
  /** @type {Array<() => void>} */
  #disposers = [];

  constructor($parent) {
    const clipId = computed(() => this.#clip.get()?.id ?? null);
    const shownSlots = computed(() => slotsOf(this.#shown.get()));
    const buses = fromStore(project, () => project.getProject().buses);
    const outputs = computed(() =>
      busesOf({ buses: buses.get() })
        // A clip goes to a bus or to Master; returns are fed by sends
        .filter(bus => bus.kind !== 'return')
        .map(({ id, name }) => ({ id, name }))
    );
    const timelinePlaying = fromStore(playbackStore, () => playbackStore.getState().isPlaying);
    const timelineTime = fromStore(playbackStore, () => playbackStore.getState().time);
    // Where the clip is heard, as the meters read it: the timeline's playhead in the clip while
    // the timeline plays (0 outside it), else the preview's own place. Only shown: the preview
    // and the player move on their own
    this.#heardAt = computed(() => {
      const clip = this.#clip.get();
      if (this.#preview.playing.get() || !timelinePlaying.get() || !clip) {
        return this.#progress.get();
      }
      const at = timelineTime.get() - clip.start;
      return at >= 0 && at < selectors.clipDuration(clip) ? at : 0;
    });

    this.#view = new InspectorView($parent, {
      state: {
        shown: this.#shown,
        changed: this.#changed,
        clip: computed(() => this.#clipInfo()),
        hue: computed(() => this.#hue()),
        duration: computed(() => {
          const clip = this.#clip.get();
          return clip ? selectors.clipDuration(clip) : 0;
        }),
        hearing: this.#hearing,
        match: this.#match,
        matchText: this.#matchText,
        waveform: this.#waveform,
        audioVersion: this.#audioVersion,
        progress: this.#heardAt,
        playing: this.#preview.playing,
        level: this.#level,
        compressorPlace: computed(() => shownSlots.get().compressor?.place ?? 'afterEq'),
        outputs
      },
      onField: (field, value) => this.#field(field, value),
      onFades: fades => this.#change(fades),
      onPlay: () => this.#togglePreview(),
      onApply: () => this.#apply(),
      onCancel: () => this.#discard(),
      onSeek: time => this.#preview.seek(time),
      onHear: side => this.#hear(side),
      onMatch: match => this.#setMatch(match),
      onOutput: output => this.#change({ output })
    });

    const playing = computed(() => this.#preview.playing.get() || timelinePlaying.get());
    this.#eq = new EqPresenter(this.#view.getEqContainer(), {
      clipId,
      eq: computed(() => this.#shown.get()?.eq ?? null),
      changed: computed(() => Boolean(this.#changed.get().eq)),
      playing,
      // A band being dragged is heard at once, on the timeline and in the preview; letting
      // go puts the EQ in the draft
      onHear: eq => this.#zone?.hearEq(eq),
      onChange: eq => this.#change({ eq }),
      onListen: band => this.#zone && audioEngine.listen(this.#zone.getId(), band),
      // What plays now: the preview, else the clip on the timeline
      readSpectrum: frequencies =>
        this.#zone ? audioEngine.tap(this.#zone.getId(), 'spectrum').read(frequencies) : null
    });
    this.#dynamics = new DynamicsPresenter(this.#view.getDynamicsContainers(), {
      clipId,
      slots: shownSlots,
      committed: computed(() => slotsOf(this.#clip.get())),
      reduction: this.#reduction,
      onChange: (type, value) => this.#change({ [type]: value })
    });

    this.#disposers.push(
      // A bus picked in the draft and then removed: the draft lets it go, the clip goes where
      // the project sent it, so Apply never names a bus that is not there
      effect(() => {
        const ids = new Set(outputs.get().map(({ id }) => id));
        untracked(() => {
          const draft = this.#draft.peek();
          if (draft.output === undefined || ids.has(draft.output)) return;
          const kept = { ...draft };
          delete kept.output;
          this.#draft.set(kept);
          const zone = this.#zone;
          if (zone) zone.preview({ output: project.getProject().clips[zone.getId()]?.output });
        });
      }),
      // The meters are read only while the clip can be heard: the mixer taps one clip at a time
      effect(() => {
        const on = playing.get() && clipId.get() !== null;
        cancelAnimationFrame(this.#frame);
        untracked(() => {
          this.#reduction.set(null);
          if (on) this.#readMeters();
          else this.#level.set(null);
        });
      }),
      // The clip changed (a command, undo) or its new audio is ready (pitch, speed)
      EventService.on(EVENT.CLIP_AUDIO_CHANGED, ({ clip }) => {
        if (clip === this.#zone) this.#read();
      }),
      // Before and After are compared by the engine: its Match loudness shows by its switch
      audioEngine.status.subscribe(({ compare }) => {
        const shown = compare && compare.clipId === this.#clip.peek()?.id;
        this.#matchText.set(shown ? matchText(compare.loudness) : '');
      }),
      EventService.on(EVENT.SIDE_PANEL_SECTION, ({ section }) => {
        if (section === 'inspector' && !this.#isOpen) {
          this.open();
        } else if (section !== 'inspector' && this.#isOpen) {
          this.close();
        }
      })
    );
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
    EventService.emitLocal(EVENT.INSPECTOR_VISIBILITY, { isOpen: true });
  }

  /** Closing is not applying: the draft is dropped, the clip sounds as the project has it */
  close() {
    this.#discard();
    this.#isOpen = false;
    this.#stopPreview();
    EventService.emitLocal(EVENT.INSPECTOR_VISIBILITY, { isOpen: false });
  }

  isOpen() {
    return this.#isOpen;
  }

  /** @param {{ getSelected: () => any } | null} tracksContainer - the tracks, for their selection */
  set(tracksContainer) {
    const zone = tracksContainer?.getSelected() ?? null;

    if (zone !== this.#zone) {
      // Another clip: the draft of this one is dropped, a band heard alone plays whole again
      this.#discard();
      if (this.#zone) audioEngine.listen(this.#zone.getId(), null);
      this.#zone = zone;
      this.#source = zone ? audioEngine.source(zone.getId()) : null;
      this.#reductionTap = zone ? audioEngine.tap(zone.getId(), 'reduction') : null;
      this.#preview.setClip(zone?.getId() ?? null);
      this.#progress.set(0);
      this.#waveform.set(this.#source?.waveform ?? null);
    }

    this.#read();
  }

  destroy() {
    this.#disposers.forEach(dispose => dispose());
    this.#disposers = [];
    cancelAnimationFrame(this.#frame);
    this.#eq?.destroy();
    this.#eq = null;
    this.#dynamics?.destroy();
    this.#dynamics = null;
    this.#preview.destroy();
    this.#view?.destroy();
    this.#view = null;
  }

  /** The selected clip as the project has it now, and its audio's version */
  #read() {
    const clip = this.#zone?.getClip() ?? null;
    batch(() => {
      this.#clip.set(clip);
      this.#audioVersion.set(this.#source?.status().version ?? null);
    });
    if (clip) this.#readFileName(clip.audioId);
  }

  /** The selected clip's reduction and level, and the master's, once a frame */
  #readMeters = () => {
    const clipId = this.#zone?.getId();
    const read = this.#reductionTap?.read() ?? null;
    if (read) this.#reduction.set(fall(this.#reduction.peek(), read));
    this.#masterLoudness ??= audioEngine.tap(MASTER, 'loudness');
    this.#level.set({
      clip: clipId ? (audioEngine.tap(clipId, 'loudness').read()?.momentary ?? null) : null,
      master: this.#masterLoudness.read()?.momentary ?? null
    });
    this.#frame = requestAnimationFrame(this.#readMeters);
  };

  /**
   * A fader moved: heard at once, or, for pitch and speed, rendered again and previewed from
   * the start
   * @param {ClipField['name']} name
   * @param {number} value
   */
  #field(name, value) {
    const field = CLIP_FIELDS[name];
    this.#change(field.write(value));
    if (!field.live) this.#stopPreview();
  }

  /**
   * A change heard and seen on the clip, kept only by Apply changes
   * @param {Partial<Clip>} fields
   */
  #change(fields) {
    const zone = this.#zone;
    if (!zone) return;

    this.#draft.set({ ...this.#draft.peek(), ...fields });
    // After: the clip with its draft, compared with it as applied
    zone.preview(fields);
    audioEngine.compare(zone.getId(), { match: this.#match.peek() });

    if (this.#hearing.peek() === 'before') {
      this.#hearing.set('after');
      audioEngine.hear('after');
    }
  }

  /**
   * Hear the clip as the project has it (before) or with the draft (after): the engine swaps
   * them where they play
   * @param {'before' | 'after'} side
   */
  #hear(side) {
    if (!this.#zone || side === this.#hearing.peek()) return;

    this.#hearing.set(side);
    audioEngine.hear(side);
  }

  /**
   * Turn Match loudness on or off; it stays so for the next compares
   * @param {boolean} match
   */
  #setMatch(match) {
    this.#match.set(match);
    audioEngine.setMatch(match);
  }

  /** The draft into the project, one undo step; a refused one stays, to change or cancel */
  #apply() {
    const zone = this.#zone;
    const commands = draftCommands(this.#draft.peek());
    if (!zone || commands.length === 0) return;

    const clipId = zone.getId();
    const result = project.transaction('Edit clip', () =>
      commands.forEach(command => project.execute({ ...command, clipId }))
    );

    if (!result.ok) {
      uiStore.actions.pushToast({ type: NOTIFY_TYPE.WARNING, msg: result.error });
      return;
    }

    this.#endDraft();
  }

  /** The clip back as the project has it */
  #discard() {
    const draft = this.#draft.peek();
    if (Object.keys(draft).length === 0) return;

    const changedAudio = 'pitch' in draft || 'stretch' in draft;
    this.#endDraft();
    if (changedAudio) this.#stopPreview();
  }

  #endDraft() {
    batch(() => {
      this.#draft.set({});
      this.#hearing.set('after');
    });
    this.#zone?.revert();
    audioEngine.compare(null);
  }

  async #togglePreview() {
    if (!this.#zone) return;

    if (this.#preview.isPlaying()) {
      this.#preview.pause();
      return;
    }

    try {
      await this.#preview.play();
    } catch (error) {
      ErrorHandler.handle(error);
    }
  }

  #stopPreview() {
    this.#preview.stop();
    this.#progress.set(0);
  }

  /** Show the source range and include the filename when it adds information to the clip title. */
  #clipInfo() {
    const clip = this.#clip.get();
    if (!clip) return null;

    const part = `${formatTime(clip.source.start, { decimals: 3 })}–${formatTime(clip.source.end, { decimals: 3 })}`;
    const filename = this.#fileNames.get().get(clip.audioId);
    const showFilename =
      filename && clip.label !== filename && clip.label !== filename.replace(/\.[^.]+$/, '');

    return { name: clip.label, source: showFilename ? `${filename} · ${part}` : part };
  }

  /** The clip's hue: its row's */
  #hue() {
    const clip = this.#clip.get();
    return clip ? clipHue(selectors.rowIndex(project.getProject(), clip.rowId)) : null;
  }

  /** @param {string} audioId */
  #readFileName(audioId) {
    if (this.#fileNames.peek().has(audioId)) return;

    const named = (/** @type {string} */ name) =>
      this.#fileNames.set(new Map(this.#fileNames.peek()).set(audioId, name));
    named('');
    audioRecord(getUuid(), audioId)
      .then(record => {
        const { filename, name } = record?.metadata ?? {};
        named(filename ?? name ?? audioId);
      })
      .catch(() => named(audioId));
  }
}
