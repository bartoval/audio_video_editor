// @ts-check

import { View, formatTenths } from '../../../../lib';
import { effect } from '../../../../lib/signal';
import {
  bindDisclosure,
  createFader,
  createMeter,
  createTabs,
  createWaveform,
  disclosureChevron,
  icon,
  setIcon
} from '../../../../ui';
import { LABEL } from '../../../../config/constants';
import { CLIP_FIELDS } from './clipFields';
import { levelShare } from '../dynamics/dynamicsRows';

/**
 * @typedef {import('../../../../project/model').Clip} Clip
 * @typedef {import('./clipFields').ClipField} ClipField
 */

/**
 * @template T
 * @typedef {import('../../../../lib/signal').ReadonlySignal<T>} ReadonlySignal
 */

/**
 * @typedef {Object} InspectorState
 * @property {ReadonlySignal<Clip | null>} shown - the selected clip, its draft over it; null:
 *   none selected
 * @property {ReadonlySignal<Record<string, boolean>>} changed - which settings the draft changes
 * @property {ReadonlySignal<{ name: string, source: string } | null>} clip - which clip, and the
 *   part of which file it plays
 * @property {ReadonlySignal<string | null>} hue - its row's
 * @property {ReadonlySignal<number>} duration - seconds
 * @property {ReadonlySignal<'before' | 'after'>} hearing
 * @property {ReadonlySignal<boolean>} match - Match loudness on
 * @property {ReadonlySignal<string>} matchText - by how much a version is turned down
 * @property {ReadonlySignal<import('../../../../ui/waveform/Waveform').WaveformSource | null>} waveform
 * @property {ReadonlySignal<unknown>} audioVersion - a new one: the waveform draws again
 * @property {ReadonlySignal<number>} progress - where the preview plays, seconds
 * @property {ReadonlySignal<boolean>} playing - the preview
 * @property {ReadonlySignal<{ clip: number | null, master: number | null } | null>} level - LUFS
 * @property {ReadonlySignal<'afterEq' | 'beforeEq'>} compressorPlace
 * @property {ReadonlySignal<Array<{ id: string, name: string }>>} outputs - the buses a clip
 *   can go to, Master last
 *
 * @typedef {Object} InspectorViewOptions
 * @property {InspectorState} state
 * @property {(name: ClipField['name'], value: number) => void} onField - a fader's value, when
 *   it is let go, and as it moves for a live one
 * @property {(fades: Partial<Clip>) => void} onFades
 * @property {() => void} onPlay
 * @property {() => void} onApply
 * @property {() => void} onCancel
 * @property {(time: number) => void} onSeek
 * @property {(side: 'before' | 'after') => void} onHear
 * @property {(match: boolean) => void} onMatch
 * @property {(output: string) => void} onOutput - the bus the clip goes to
 */

/** Seconds as the fade fields show them */
const formatSeconds = (/** @type {number} */ seconds) => String(Math.round(seconds * 100) / 100);

/**
 * The fades in one line, for the row that opens them: "in 0.5 s smooth · out 1.2 s linear";
 * a side without a fade is left out
 * @param {Clip} clip
 */
const summarizeFades = ({ fadeIn, fadeOut, fadeInCurve, fadeOutCurve }) => {
  const side = (/** @type {string} */ name, /** @type {number} */ length, curve) =>
    length > 0
      ? `${name} ${formatSeconds(length)} s ${LABEL.FADE_CURVES[curve].toLowerCase()}`
      : '';
  const sides = [side('in', fadeIn, fadeInCurve), side('out', fadeOut, fadeOutCurve)].filter(
    Boolean
  );

  return sides.length > 0 ? sides.join(' · ') : LABEL.INSPECTOR_NO_FADES;
};

/**
 * A loudness as shown, its unit in the row's name: "−14.2"; a dash while nothing is measured
 * @param {number | null} lufs
 */
const formatLufs = lufs => (lufs === null || !Number.isFinite(lufs) ? '–' : formatTenths(lufs));

/**
 * A dot after a setting's name while its value is not the project's: a change not applied yet
 * @param {string} name
 */
const changedDot = name =>
  `<span class="dot" data-changed="${name}" role="img" aria-label="${LABEL.CHANGED}" hidden></span>`;

/**
 * A setting with a fader: its name, the fader, the value
 * @param {ClipField} field
 */
const faderRow = ({ name, label, min, max, step }) => `
  <div class="setting">
    <label class="setting__label" for="inspector-${name}">${label}${changedDot(name)}</label>
    <input id="inspector-${name}" data-ref="${name}" type="range" class="slider" min="${min}" max="${max}" step="${step}" disabled>
    <span data-ref="${name}Value" class="setting__value"></span>
  </div>
`;

/**
 * A fade's length (seconds) and curve
 * @param {'fadeIn' | 'fadeOut'} name
 * @param {string} label
 */
const fadeRow = (name, label) => `
  <div class="setting">
    <label class="setting__label" for="inspector-${name}">${label}${changedDot(name)}</label>
    <div class="inspector-fade">
      <div class="field field--sm inspector-seconds">
        <input id="inspector-${name}" data-ref="${name}" data-fade="${name}" type="number" class="input" min="0" step="0.1" disabled>
        <span class="field__unit">s</span>
      </div>
      <select data-ref="${name}Curve" data-fade="${name}Curve" class="select select--sm inspector-curve" aria-label="${LABEL.FADE_CURVE(label)}" disabled>
        ${Object.entries(LABEL.FADE_CURVES)
          .map(([curve, text]) => `<option value="${curve}">${text}</option>`)
          .join('')}
      </select>
    </div>
  </div>
`;

/** @type {Array<'gate' | 'eq' | 'compressor' | 'deesser'>} */
const effectStages = ['gate', 'eq', 'compressor', 'deesser'];

/** The path follows the effect switches and the order of the modules below it. */
const signalPath = () => `
  <ol class="inspector-path" data-ref="signalPath" aria-label="${LABEL.INSPECTOR_SIGNAL_PATH}">
    <li><span class="dot dot--lamp"></span>${LABEL.INSPECTOR_CLIP}</li>
    ${effectStages
      .map(stage => {
        const title = stage === 'eq' ? LABEL.EQ_TITLE : LABEL.DYNAMICS_TITLES[stage];
        return `<li data-ref="path-${stage}" style="--stage-color: var(--fn-${stage})">
        <span class="dot dot--lamp"></span>
        ${stage === 'compressor' ? LABEL.INSPECTOR_COMP_SHORT : title}
        <span class="visually-hidden" data-bypass>${LABEL.INSPECTOR_BYPASSED}</span>
      </li>`;
      })
      .join('')}
    <li><span class="dot dot--lamp"></span>${LABEL.INSPECTOR_OUTPUT}</li>
  </ol>`;

/**
 * Keep the nodes mounted unless the compressor changes place.
 * @param {HTMLElement} $eq
 * @param {HTMLElement} $compressor
 * @param {boolean} before
 */
function placeCompressor($eq, $compressor, before) {
  if (before && $compressor.nextElementSibling !== $eq) $eq.before($compressor);
  else if (!before && $eq.nextElementSibling !== $compressor) $eq.after($compressor);
}

const template = () => `
  <div class="inspector-panel">
    <div class="inspector-clip" data-ref="clipHeader">
      <div class="inspector-clip__text">
        <span class="inspector-clip__name" data-ref="clipName"></span>
        <small class="inspector-clip__source" data-ref="clipSource"></small>
      </div>
      <div class="inspector-strip">
        <button type="button" data-ref="playBtn" data-action="play" class="button button--primary button--toned button--icon button--sm button--play" disabled aria-label="${LABEL.PLAY_PREVIEW}" data-tooltip="${LABEL.PLAY_PREVIEW}">
          ${icon('play-fill')}
        </button>
        <div data-ref="waveformContainer" class="inspector-waveform-container surface surface--well surface--tinted"></div>
      </div>
    </div>
    <div class="inspector-hearing">
      <div class="inspector-hearing__mode">
        <div data-ref="hear"></div>
        <p class="inspector-hearing__text" id="inspector-hearing-status" data-ref="hearing"></p>
      </div>
      <label class="inspector-match" data-tooltip="${LABEL.INSPECTOR_MATCH_HINT}">
        <input type="checkbox" class="switch switch--lamp" data-ref="match" disabled>
        <span>${LABEL.INSPECTOR_MATCH_LOUDNESS}</span>
        <small class="inspector-match__offset" data-ref="matchOffset"></small>
      </label>
    </div>
    <div class="inspector-body">
      <!-- The clip and where it goes, at hand; then its effects, in the order the sound goes through -->
      <!-- Clip over Output: one column beside the effects when the Inspector is wide -->
      <div class="inspector-column">
      <section class="inspector-section inspector-section--clip surface surface--card" aria-labelledby="inspector-clip-heading">
        <h2 class="inspector-heading" id="inspector-clip-heading">${LABEL.INSPECTOR_CLIP}</h2>
        ${faderRow(CLIP_FIELDS.pitch)}
        ${faderRow(CLIP_FIELDS.speed)}
        ${faderRow(CLIP_FIELDS.gain)}
        <!-- Closed, the fades read as one line; open, each has its length and curve -->
        <button type="button" class="setting inspector-fades-toggle disclosure" data-ref="fadesToggle" aria-controls="inspector-fades" disabled>
          <span class="setting__label">${LABEL.FADES}${changedDot('fades')}</span>
          <span class="inspector-fades-summary" data-ref="fadesSummary"></span>
          <span class="inspector-fades-chevron">${disclosureChevron()}</span>
        </button>
        <div class="inspector-fades reveal" id="inspector-fades" data-ref="fades" hidden>
          ${fadeRow('fadeIn', LABEL.FADE_IN)}
          ${fadeRow('fadeOut', LABEL.FADE_OUT)}
        </div>
      </section>
      <section class="inspector-section inspector-section--output surface surface--card" aria-labelledby="inspector-output-heading">
        <h2 class="inspector-heading" id="inspector-output-heading">${LABEL.INSPECTOR_OUTPUT}</h2>
        <div class="setting">
          <label class="setting__label" for="inspector-output" data-tooltip="${LABEL.INSPECTOR_TO_HINT}">${LABEL.INSPECTOR_TO}${changedDot('output')}</label>
          <select id="inspector-output" data-ref="output" class="select select--sm inspector-output" disabled></select>
        </div>
        ${faderRow(CLIP_FIELDS.pan)}
        <div class="setting">
          <span class="setting__label" data-tooltip="${LABEL.LEVEL_HINT}">${LABEL.LEVEL}<span class="inspector-unit">${LABEL.LEVEL_UNIT}</span></span>
          <div class="inspector-level" data-ref="level"></div>
          <span data-ref="levelValue" class="setting__value"></span>
        </div>
      </section>
      </div>
      <section class="inspector-section inspector-section--effects surface surface--card" aria-labelledby="inspector-effects-heading">
        <div class="inspector-heading-row">
          <h2 class="inspector-heading" id="inspector-effects-heading">${LABEL.INSPECTOR_EFFECTS}</h2>
          <span class="inspector-note">${LABEL.INSPECTOR_SIGNAL_ORDER}</span>
        </div>
        ${signalPath()}
        <!-- Gate, EQ, compressor (or compressor, EQ), de-esser -->
        <div class="inspector-effects">
          <div data-ref="gate"></div>
          <div data-ref="eq"></div>
          <div data-ref="compressor"></div>
          <div data-ref="deesser"></div>
        </div>
      </section>
    </div>
    <!-- Every change of the clip, the EQ's too, is kept or dropped here -->
    <div class="inspector-actions" data-ref="actions">
      <span class="inspector-actions__changes" data-ref="changes" aria-live="polite"></span>
      <button type="button" data-ref="cancelBtn" data-action="cancel" class="button button--sm" disabled>${LABEL.CANCEL}</button>
      <button type="button" data-ref="applyBtn" data-action="apply" class="button button--primary button--flat button--sm" disabled>${LABEL.APPLY_CHANGES}</button>
    </div>
  </div>
`;

/**
 * The Inspector of the selected clip, in the side panel: renders its presenter's signals and
 * reports what the user does. Nothing moves as state changes: every control stays in place,
 * disabled until it can be used.
 */
export default class InspectorView extends View {
  /** @type {InspectorViewOptions} */
  #options;
  /** @type {HTMLElement} */
  #$panel;
  /** The panel's own elements by their data-ref, taken before the EQ and dynamics mount theirs */
  /** @type {Map<string, HTMLElement>} */
  #refs = new Map();
  /** @type {Array<() => void>} */
  #disposers = [];
  /** @type {Array<{ destroy: () => void }>} */
  #parts = [];

  /**
   * @param {HTMLElement} $parent
   * @param {InspectorViewOptions} options
   */
  constructor($parent, options) {
    super($parent);
    this.#options = options;
    this.mount();
  }

  /** Where the selected clip's EQ goes (EqPresenter) */
  getEqContainer() {
    return this.#ref('eq');
  }

  /** Where the selected clip's gate, compressor and de-esser go (DynamicsPresenter) */
  getDynamicsContainers() {
    return {
      gate: this.#ref('gate'),
      compressor: this.#ref('compressor'),
      deesser: this.#ref('deesser')
    };
  }

  render() {
    const $wrapper = document.createElement('div');
    $wrapper.innerHTML = template();
    this.#$panel = /** @type {HTMLElement} */ ($wrapper.firstElementChild);
    this.#$panel.querySelectorAll('[data-ref]').forEach($el => {
      this.#refs.set(
        /** @type {HTMLElement} */ ($el).dataset.ref ?? '',
        /** @type {HTMLElement} */ ($el)
      );
    });
    this.$parent.append(this.#$panel);
  }

  onMount() {
    const { state } = this.#options;
    const enabled = () => state.shown.get() !== null;

    const faders = Object.values(CLIP_FIELDS).map(field => this.#bindFader(field));
    const waveform = createWaveform({
      label: LABEL.PREVIEW_POSITION,
      onSeek: time => this.#options.onSeek(time)
    });
    this.#ref('waveformContainer').append(waveform.el);
    const meters = [
      createMeter({ label: LABEL.LEVEL_CLIP }),
      createMeter({ label: LABEL.LEVEL_MASTER })
    ];
    this.#ref('level').append(...meters.map(({ el }) => el));
    const hear = createTabs({
      tabs: [
        { id: 'before', label: LABEL.INSPECTOR_BEFORE, tooltip: LABEL.INSPECTOR_BEFORE_HINT },
        { id: 'after', label: LABEL.INSPECTOR_AFTER, tooltip: LABEL.INSPECTOR_AFTER_HINT }
      ],
      active: state.hearing.peek(),
      label: LABEL.INSPECTOR_HEAR,
      className: 'inspector-hear tabs--keys',
      onSelect: side => this.#options.onHear(/** @type {'before' | 'after'} */ (side))
    });
    hear.el.setAttribute('aria-describedby', 'inspector-hearing-status');
    this.#ref('hear').replaceWith(hear.el);
    // Opening the fades changes nothing of the clip: it is the view's own
    const fades = bindDisclosure(this.#ref('fadesToggle'), this.#ref('fades'));
    this.#parts.push(...faders, waveform, hear, fades);

    const $fadeInputs = /** @type {HTMLInputElement[]} */ (
      Array.from(this.#$panel.querySelectorAll('[data-fade]'))
    );
    const $dots = /** @type {HTMLElement[]} */ (
      Array.from(this.#$panel.querySelectorAll('[data-changed]'))
    );
    const $match = /** @type {HTMLInputElement} */ (this.#ref('match'));
    const $output = /** @type {HTMLSelectElement} */ (this.#ref('output'));
    const $play = this.#ref('playBtn');

    this.#disposers.push(
      // Which clip, and where it plays from; the same two lines without one, so nothing moves
      effect(() => {
        const clip = state.clip.get();
        this.#ref('clipName').textContent = clip?.name ?? LABEL.INSPECTOR_NO_CLIP;
        this.#ref('clipSource').textContent = clip?.source || ' ';
      }),
      effect(() => {
        const on = enabled();
        this.#$panel.classList.toggle('is-disabled', !on);
        [...$fadeInputs, this.#ref('fadesToggle'), $play, $output].forEach($control => {
          /** @type {HTMLInputElement} */ ($control).disabled = !on;
        });
      }),
      // The settings as shown: the draft over the project's
      effect(() => {
        const clip = state.shown.get();
        if (!clip) return;
        const duration = state.duration.get();
        this.#ref('fadesSummary').textContent = summarizeFades(clip);
        const fadeIn = /** @type {HTMLInputElement} */ (this.#ref('fadeIn'));
        const fadeOut = /** @type {HTMLInputElement} */ (this.#ref('fadeOut'));
        fadeIn.value = formatSeconds(clip.fadeIn);
        fadeOut.value = formatSeconds(clip.fadeOut);
        /** @type {HTMLSelectElement} */ (this.#ref('fadeInCurve')).value = clip.fadeInCurve;
        /** @type {HTMLSelectElement} */ (this.#ref('fadeOutCurve')).value = clip.fadeOutCurve;
        // Together the fades fit in the clip: each can take what the other leaves
        fadeIn.max = formatSeconds(Math.max(0, duration - clip.fadeOut));
        fadeOut.max = formatSeconds(Math.max(0, duration - clip.fadeIn));
      }),
      // Where the clip goes: a bus of the Mixer, or Master
      effect(() => {
        const outputs = state.outputs.get();
        $output.replaceChildren(
          ...outputs.map(({ id, name }) => {
            const $option = document.createElement('option');
            $option.value = id;
            $option.textContent = name;
            return $option;
          })
        );
        $output.value = state.shown.peek()?.output ?? '';
      }),
      effect(() => {
        $output.value = state.shown.get()?.output ?? '';
      }),
      // Changes not kept yet: marked, counted, kept or dropped. Before and After sound the same
      // until something changes
      effect(() => {
        const changed = state.changed.get();
        const changes = Object.values(changed).filter(Boolean).length;
        const marked = { ...changed, fades: changed.fadeIn || changed.fadeOut };
        $dots.forEach(
          $dot => ($dot.hidden = !marked[/** @type {string} */ ($dot.dataset.changed)])
        );
        this.#ref('changes').textContent = LABEL.INSPECTOR_CHANGES(changes);
        /** @type {HTMLButtonElement} */ (this.#ref('applyBtn')).disabled = changes === 0;
        /** @type {HTMLButtonElement} */ (this.#ref('cancelBtn')).disabled = changes === 0;
        hear.setDisabled('before', changes === 0);
        hear.setDisabled('after', changes === 0);
        $match.disabled = changes === 0;
        const hearing = state.hearing.get();
        if (hear.getActive() !== hearing) hear.select(hearing);
        this.#ref('hearing').textContent =
          changes === 0
            ? LABEL.INSPECTOR_HEARING_CLIP
            : hearing === 'before'
              ? LABEL.INSPECTOR_HEARING_BEFORE
              : LABEL.INSPECTOR_HEARING_AFTER;
      }),
      effect(() => {
        $match.checked = state.match.get();
      }),
      effect(() => {
        this.#ref('matchOffset').textContent = state.matchText.get() || ' ';
      }),
      effect(() => {
        const hue = state.hue.get();
        this.#ref('clipHeader').classList.toggle('surface--clip-reflection', hue !== null);
        if (hue === null) {
          this.#$panel.style.removeProperty('--clip-hue');
          return;
        }
        if (this.#$panel.style.getPropertyValue('--clip-hue') === hue) return;
        this.#$panel.style.setProperty('--clip-hue', hue);
        // The waveform reads its colour when it draws
        waveform.refresh();
      }),
      effect(() => {
        waveform.setSource(state.waveform.get());
        waveform.setHighlight(0, 0);
      }),
      effect(() => waveform.setRange(0, state.duration.get())),
      effect(() => {
        state.audioVersion.get();
        waveform.refresh();
      }),
      effect(() => waveform.setHighlight(0, state.progress.get())),
      effect(() => {
        const playing = state.playing.get();
        setIcon(
          /** @type {HTMLElement} */ ($play.querySelector('i')),
          playing ? 'pause-fill' : 'play-fill'
        );
        $play.classList.toggle('is-active', playing);
      }),
      effect(() => {
        const level = state.level.get();
        const [clip, master] = meters;
        const spoken = (/** @type {number | null} */ lufs) =>
          lufs === null ? '' : `${formatLufs(lufs)} ${LABEL.LEVEL_UNIT}`;
        clip.set(levelShare(level?.clip ?? null), spoken(level?.clip ?? null));
        master.set(levelShare(level?.master ?? null), spoken(level?.master ?? null));
        this.#ref('levelValue').textContent = formatLufs(level?.clip ?? null);
      }),
      // The compressor's place in the chain: after the EQ, or before it
      effect(() => {
        const before = state.compressorPlace.get() === 'beforeEq';
        placeCompressor(this.#ref('eq'), this.#ref('compressor'), before);
        placeCompressor(this.#ref('path-eq'), this.#ref('path-compressor'), before);
      }),
      // Without a clip the path stays in place, its lamps dark
      effect(() => {
        const clip = state.shown.get();
        const $path = this.#ref('signalPath');
        $path.classList.toggle('is-disabled', !clip);
        $path
          .querySelectorAll('.dot--lamp')
          .forEach($lamp => $lamp.classList.toggle('is-off', !clip));
        if (!clip) return;
        for (const stage of effectStages) {
          const $stage = this.#ref(`path-${stage}`);
          // The EQ switch starts on with a flat curve; an unset dynamics slot starts off.
          const active = clip[stage]?.on ?? stage === 'eq';
          $stage.querySelector('.dot--lamp').classList.toggle('is-off', !active);
          if (active) delete $stage.dataset.tooltip;
          else $stage.dataset.tooltip = LABEL.INSPECTOR_BYPASSED;
          $stage.querySelector('[data-bypass]').toggleAttribute('hidden', active);
        }
      })
    );

    this.#$panel.addEventListener('click', this.#onClick);
    this.#$panel.addEventListener('change', this.#onChange);
  }

  onDestroy() {
    this.#disposers.forEach(dispose => dispose());
    this.#disposers = [];
    this.#parts.forEach(part => part.destroy());
    this.#parts = [];
    this.#$panel?.removeEventListener('click', this.#onClick);
    this.#$panel?.removeEventListener('change', this.#onChange);
    this.#$panel?.remove();
    super.onDestroy();
  }

  /**
   * A setting's fader: its value follows the clip as shown; moved, its value shows at once and is
   * reported when let go, and as it moves for a live one
   * @param {ClipField} field
   */
  #bindFader(field) {
    const { state, onField } = this.#options;
    const $input = /** @type {HTMLInputElement} */ (this.#ref(field.name));
    const $value = this.#ref(`${field.name}Value`);
    const fader = createFader($input, { origin: field.origin, $value, parse: field.parse });
    const show = (/** @type {number} */ value) => ($value.textContent = field.format(value));
    // A live value comes back through the clip as shown; the others show it here until let go
    const onInput = () => {
      if (field.live) onField(field.name, Number($input.value));
      else show(Number($input.value));
    };
    const onCommit = () => onField(field.name, Number($input.value));
    $input.addEventListener('input', onInput);
    $input.addEventListener('change', onCommit);

    const dispose = effect(() => {
      const clip = state.shown.get();
      $input.disabled = clip === null;
      const value = clip ? field.read(clip) : (field.origin ?? 0);
      $input.value = String(value);
      show(value);
      fader.sync();
    });

    return {
      destroy: () => {
        dispose();
        $input.removeEventListener('input', onInput);
        $input.removeEventListener('change', onCommit);
        fader.destroy();
      }
    };
  }

  /** @param {MouseEvent} event */
  #onClick = event => {
    const $button = /** @type {HTMLElement | null} */ (
      /** @type {HTMLElement} */ (event.target).closest('[data-action]')
    );
    const action = $button?.dataset.action;
    if (action === 'play') this.#options.onPlay();
    else if (action === 'apply') this.#options.onApply();
    else if (action === 'cancel') this.#options.onCancel();
  };

  /**
   * A fade's length or curve (on commit: typing a length plays nothing until it is done), or
   * Match loudness
   * @param {Event} event
   */
  #onChange = event => {
    const $field = /** @type {HTMLInputElement | HTMLSelectElement} */ (event.target);
    const fade = $field.dataset.fade;
    if (fade === 'fadeIn' || fade === 'fadeOut') {
      this.#options.onFades({ [fade]: Math.max(0, Number($field.value) || 0) });
    } else if (fade) {
      this.#options.onFades({ [fade]: $field.value });
    } else if ($field.dataset.ref === 'output') {
      this.#options.onOutput($field.value);
    } else if ($field.dataset.ref === 'match') {
      this.#options.onMatch(/** @type {HTMLInputElement} */ ($field).checked);
    }
  };

  /** @param {string} ref */
  #ref(ref) {
    return /** @type {HTMLElement} */ (this.#refs.get(ref));
  }
}
