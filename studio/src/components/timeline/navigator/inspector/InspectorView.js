import { View } from '../../../../lib';
import {
  createFader,
  createMeter,
  createTabs,
  createWaveform,
  icon,
  setIcon,
  startDrag
} from '../../../../ui';
import { LABEL } from '../../../../config/constants';
import { VOLUME_CEILING, VOLUME_FLOOR, VOLUME_STEP, formatVolume } from './volume';
import { levelShare } from '../dynamics/dynamicsRows';

/** Seconds as the fade fields show them */
const formatSeconds = seconds => String(Math.round(seconds * 100) / 100);

/** Semitones, signed: "+3 st" */
const formatPitch = value => `${Number(value) > 0 ? '+' : ''}${value} st`;

/**
 * A typed pan, as shown (L20, C, R35) or as a number (-20 is left)
 * @param {string} text
 */
const parsePan = text => {
  const typed = text.trim().toUpperCase();
  if (typed === LABEL.PAN_CENTER) return 0;
  const amount = parseFloat(typed.replace(/^[LR]\s*/, '').replace(',', '.'));

  return typed.startsWith('L') ? -amount : amount;
};

/**
 * The fades in one line, for the row that opens them: "in 0.5 s smooth · out 1.2 s linear";
 * a side without a fade is left out
 * @param {{ fadeIn?: number, fadeOut?: number, fadeInCurve?: string, fadeOutCurve?: string } | null} fades
 */
const summarizeFades = fades => {
  const side = (/** @type {string} */ name, length = 0, curve = 'log') =>
    length > 0
      ? `${name} ${formatSeconds(length)} s ${LABEL.FADE_CURVES[curve].toLowerCase()}`
      : '';
  const sides = [
    side('in', fades?.fadeIn, fades?.fadeInCurve),
    side('out', fades?.fadeOut, fades?.fadeOutCurve)
  ].filter(Boolean);

  return sides.length > 0 ? sides.join(' · ') : LABEL.INSPECTOR_NO_FADES;
};

/**
 * A dot after a field's name while its value is not the project's: a change not applied yet
 * @param {string} field
 */
const changedDot = field =>
  `<span class="inspector-changed" data-changed="${field}" role="img" aria-label="${LABEL.CHANGED}" hidden></span>`;

/**
 * A setting with a slider: its name, the slider, the value
 * @param {string} ref
 * @param {string} label
 * @param {{ min: number, max: number, step?: number, value: number, shown: string }} range
 */
const sliderRow = (ref, label, { min, max, step = 1, value, shown }) => `
  <div class="inspector-field">
    <label class="inspector-field__label" for="inspector-${ref}">${label}${changedDot(ref)}</label>
    <input id="inspector-${ref}" data-ref="${ref}" type="range" class="slider" min="${min}" max="${max}" step="${step}" value="${value}" disabled>
    <span data-ref="${ref}Value" class="inspector-value">${shown}</span>
  </div>
`;

/**
 * A fade's length (seconds) and curve
 * @param {'in' | 'out'} side
 * @param {string} label
 */
const fadeRow = (side, label) => {
  const ref = side === 'in' ? 'fadeIn' : 'fadeOut';

  return `
    <div class="inspector-field">
      <label class="inspector-field__label" for="inspector-${ref}">${label}${changedDot(ref)}</label>
      <div class="inspector-fade">
        <div class="field field--sm inspector-seconds">
          <input id="inspector-${ref}" data-ref="${ref}" type="number" class="input" min="0" step="0.1" value="0" disabled>
          <span class="field__unit">s</span>
        </div>
        <select data-ref="${ref}Curve" class="select select--sm inspector-curve" aria-label="${LABEL.FADE_CURVE(label)}" disabled>
          <option value="log">${LABEL.FADE_CURVES.log}</option>
          <option value="linear">${LABEL.FADE_CURVES.linear}</option>
          <option value="s">${LABEL.FADE_CURVES.s}</option>
        </select>
      </div>
    </div>
  `;
};

/**
 * A loudness as shown, its unit in the row's name: "−14.2"; a dash while nothing is measured
 * @param {number | null} lufs
 */
const formatLufs = lufs =>
  lufs === null || !Number.isFinite(lufs) ? '–' : lufs.toFixed(1).replace('-', '−');

/** Pure view for Inspector - handles DOM rendering and user interactions */
export default class InspectorView extends View {
  #$parent = null;
  #$panel = null;
  #$header = null;
  #$closeBtn = null;
  #$pitchInput = null;
  #$pitchValue = null;
  #$speedInput = null;
  #$speedValue = null;
  #$gainInput = null;
  #$gainValue = null;
  #$panInput = null;
  #$panValue = null;
  #$fadeIn = null;
  #$fadeInCurve = null;
  #$fadeOut = null;
  #$fadeOutCurve = null;
  #$fadesToggle = null;
  #$fadesSummary = null;
  #$fades = null;
  #$clipName = null;
  #$clipSource = null;
  #$eq = null;
  /** @type {Record<'gate' | 'compressor' | 'deesser', HTMLElement> | null} */
  #$dynamics = null;
  #$levelValue = null;
  /** The level now: the clip's, then the master's */
  /** @type {ReturnType<typeof createMeter>[]} */
  #meters = [];
  #$playBtn = null;
  #$applyBtn = null;
  #$cancelBtn = null;
  #$changes = null;
  #$hearing = null;
  /** @type {HTMLElement[]} */
  #$changedDots = [];
  #$waveformContainer = null;
  #waveform = null;
  /** The sliders drawn as faders, filled from their neutral value */
  /** @type {ReturnType<typeof createFader>[]} */
  #faders = [];
  /** Before | After: the clip as applied, or with the changes */
  /** @type {ReturnType<typeof createTabs> | null} */
  #hear = null;

  #isDragging = false;
  /** Docked inside the side panel: no drag, no floating position, no close button */
  #isDocked = false;
  /** @type {(() => void) | null} */
  #cancelDrag = null;
  #dragOffset = { x: 0, y: 0 };
  #hasSelection = false;

  #onClose = null;
  #onPitchPreview = null;
  #onPitchChange = null;
  #onSpeedChange = null;
  #onGainPreview = null;
  #onGainChange = null;
  #onPanPreview = null;
  #onPanChange = null;
  #onFadeChange = null;
  #onPlayClick = null;
  #onApply = null;
  #onCancel = null;
  #onSeek = null;
  #onHear = null;
  /** What is heard, and Match loudness's line after it */
  #hearingText = '';
  #matchText = '';

  constructor($parent, callbacks = {}) {
    super($parent);
    this.#$parent = $parent;

    this.#onClose = callbacks.onClose || (() => {});
    this.#onPitchPreview = callbacks.onPitchPreview || (() => {});
    this.#onPitchChange = callbacks.onPitchChange || (() => {});
    this.#onSpeedChange = callbacks.onSpeedChange || (() => {});
    this.#onGainPreview = callbacks.onGainPreview || (() => {});
    this.#onGainChange = callbacks.onGainChange || (() => {});
    this.#onPanPreview = callbacks.onPanPreview || (() => {});
    this.#onPanChange = callbacks.onPanChange || (() => {});
    this.#onFadeChange = callbacks.onFadeChange || (() => {});
    this.#onPlayClick = callbacks.onPlayClick || (() => {});
    this.#onApply = callbacks.onApply || (() => {});
    this.#onCancel = callbacks.onCancel || (() => {});
    this.#onSeek = callbacks.onSeek || (() => {});
    this.#onHear = callbacks.onHear || (() => {});

    this.mount();
  }

  template() {
    return `
      <div class="inspector-panel">
        <div class="inspector-header">
          <span class="inspector-title">${LABEL.TAB_INSPECTOR}</span>
          <button class="inspector-close" data-tooltip="${LABEL.INSPECTOR_CLOSE_HINT}" aria-label="${LABEL.INSPECTOR_CLOSE}">
            ${icon('x-lg')}
          </button>
        </div>
        <div class="inspector-clip">
          <div class="inspector-clip__text">
            <span class="inspector-clip__name" data-ref="clipName">${LABEL.INSPECTOR_NO_CLIP}</span>
            <small class="inspector-clip__source" data-ref="clipSource">&nbsp;</small>
          </div>
          <div data-ref="hear"></div>
        </div>
        <p class="inspector-hearing" data-ref="hearing">${LABEL.INSPECTOR_HEARING_CLIP}</p>
        <div class="inspector-body">
          <div class="inspector-strip">
            <button data-ref="playBtn" class="button button--primary button--icon button--play" disabled aria-label="${LABEL.PLAY_PREVIEW}">
              ${icon('play-fill')}
            </button>
            <div data-ref="waveformContainer" class="inspector-waveform-container surface surface--well surface--tinted"></div>
          </div>
          <!-- In the order the sound goes through: the clip, its effects, where it goes -->
          <section class="inspector-section inspector-section--clip surface surface--card" aria-labelledby="inspector-clip-heading">
            <h2 class="inspector-heading" id="inspector-clip-heading">${LABEL.INSPECTOR_CLIP}</h2>
            ${sliderRow('pitch', LABEL.PITCH, { min: -12, max: 12, value: 0, shown: formatPitch(0) })}
            ${sliderRow('speed', LABEL.SPEED, { min: 50, max: 200, value: 100, shown: '100%' })}
            ${sliderRow('gain', LABEL.VOLUME, { min: VOLUME_FLOOR, max: VOLUME_CEILING, step: VOLUME_STEP, value: 0, shown: formatVolume(0) })}
            <!-- Closed, the fades read as one line; open, each has its length and curve -->
            <button type="button" class="inspector-field inspector-fades-toggle" data-ref="fadesToggle" aria-expanded="false" aria-controls="inspector-fades" disabled>
              <span class="inspector-field__label">${LABEL.FADES}${changedDot('fades')}</span>
              <span class="inspector-fades-summary" data-ref="fadesSummary">${LABEL.INSPECTOR_NO_FADES}</span>
              <span class="inspector-fades-chevron">${icon('chevron-right')}</span>
            </button>
            <div class="inspector-fades reveal" id="inspector-fades" data-ref="fades" hidden>
              ${fadeRow('in', LABEL.FADE_IN)}
              ${fadeRow('out', LABEL.FADE_OUT)}
            </div>
          </section>
          <section class="inspector-section inspector-section--effects surface surface--card" aria-labelledby="inspector-effects-heading">
            <div class="inspector-heading-row">
              <h2 class="inspector-heading" id="inspector-effects-heading">${LABEL.INSPECTOR_EFFECTS}</h2>
              <span class="inspector-note">${LABEL.INSPECTOR_SIGNAL_ORDER}</span>
            </div>
            <!-- Gate, EQ, compressor (or compressor, EQ), de-esser -->
            <div class="inspector-effects">
              <div data-ref="gate"></div>
              <div data-ref="eq"></div>
              <div data-ref="compressor"></div>
              <div data-ref="deesser"></div>
            </div>
          </section>
          <section class="inspector-section inspector-section--output surface surface--card" aria-labelledby="inspector-output-heading">
            <h2 class="inspector-heading" id="inspector-output-heading">${LABEL.INSPECTOR_OUTPUT}</h2>
            ${sliderRow('pan', LABEL.PAN, { min: -100, max: 100, value: 0, shown: LABEL.PAN_CENTER })}
            <div class="inspector-field">
              <span class="inspector-field__label" data-tooltip="${LABEL.LEVEL_HINT}">${LABEL.LEVEL}<span class="inspector-unit">${LABEL.LEVEL_UNIT}</span></span>
              <div class="inspector-level" data-ref="level"></div>
              <span data-ref="levelValue" class="inspector-value">${formatLufs(null)}</span>
            </div>
          </section>
        </div>
        <!-- Every change of the clip, the EQ's too, is kept or dropped here -->
        <div class="inspector-actions" data-ref="actions">
          <span class="inspector-actions__changes" data-ref="changes" aria-live="polite">${LABEL.INSPECTOR_CHANGES(0)}</span>
          <button type="button" data-ref="cancelBtn" class="button button--sm" disabled>${LABEL.CANCEL}</button>
          <button type="button" data-ref="applyBtn" class="button button--primary button--sm" disabled>${LABEL.APPLY_CHANGES}</button>
        </div>
      </div>
    `;
  }

  /** Where the selected clip's EQ goes (EqPresenter) */
  getEqContainer() {
    return this.#$eq;
  }

  /** Where the selected clip's gate, compressor and de-esser go (DynamicsPresenter) */
  getDynamicsContainers() {
    return this.#$dynamics;
  }

  render() {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = this.template();
    this.#$panel = wrapper.firstElementChild;
    this.#isDocked = this.#$parent.classList.contains('side-panel__pane');
    this.#$panel.classList.toggle('inspector-panel--docked', this.#isDocked);
    this.#$parent.appendChild(this.#$panel);

    this.#$header = this.#$panel.querySelector('.inspector-header');
    this.#$closeBtn = this.#$header.querySelector('button');
    this.#$pitchInput = this.#$panel.querySelector('[data-ref="pitch"]');
    this.#$pitchValue = this.#$panel.querySelector('[data-ref="pitchValue"]');
    this.#$speedInput = this.#$panel.querySelector('[data-ref="speed"]');
    this.#$speedValue = this.#$panel.querySelector('[data-ref="speedValue"]');
    this.#$gainInput = this.#$panel.querySelector('[data-ref="gain"]');
    this.#$gainValue = this.#$panel.querySelector('[data-ref="gainValue"]');
    this.#$panInput = this.#$panel.querySelector('[data-ref="pan"]');
    this.#$panValue = this.#$panel.querySelector('[data-ref="panValue"]');
    this.#$fadeIn = this.#$panel.querySelector('[data-ref="fadeIn"]');
    this.#$fadeInCurve = this.#$panel.querySelector('[data-ref="fadeInCurve"]');
    this.#$fadeOut = this.#$panel.querySelector('[data-ref="fadeOut"]');
    this.#$fadeOutCurve = this.#$panel.querySelector('[data-ref="fadeOutCurve"]');
    this.#$fadesToggle = this.#$panel.querySelector('[data-ref="fadesToggle"]');
    this.#$fadesSummary = this.#$panel.querySelector('[data-ref="fadesSummary"]');
    this.#$fades = this.#$panel.querySelector('[data-ref="fades"]');
    this.#$clipName = this.#$panel.querySelector('[data-ref="clipName"]');
    this.#$clipSource = this.#$panel.querySelector('[data-ref="clipSource"]');
    this.#$eq = this.#$panel.querySelector('[data-ref="eq"]');
    this.#$dynamics = {
      gate: this.#$panel.querySelector('[data-ref="gate"]'),
      compressor: this.#$panel.querySelector('[data-ref="compressor"]'),
      deesser: this.#$panel.querySelector('[data-ref="deesser"]')
    };
    this.#$levelValue = this.#$panel.querySelector('[data-ref="levelValue"]');
    this.#meters = [
      createMeter({ label: LABEL.LEVEL_CLIP }),
      createMeter({ label: LABEL.LEVEL_MASTER })
    ];
    this.#$panel.querySelector('[data-ref="level"]').append(...this.#meters.map(({ el }) => el));
    this.#$playBtn = this.#$panel.querySelector('[data-ref="playBtn"]');
    this.#$applyBtn = this.#$panel.querySelector('[data-ref="applyBtn"]');
    this.#$cancelBtn = this.#$panel.querySelector('[data-ref="cancelBtn"]');
    this.#$changes = this.#$panel.querySelector('[data-ref="changes"]');
    this.#$hearing = this.#$panel.querySelector('[data-ref="hearing"]');
    this.#$changedDots = Array.from(this.#$panel.querySelectorAll('[data-changed]'));
    this.#hear = createTabs({
      tabs: [
        { id: 'before', label: LABEL.INSPECTOR_BEFORE, disabled: true },
        { id: 'after', label: LABEL.INSPECTOR_AFTER, disabled: true }
      ],
      active: 'after',
      label: LABEL.INSPECTOR_HEAR,
      className: 'inspector-hear tabs--keys',
      onSelect: id => this.#onHear(id)
    });
    this.#$panel.querySelector('[data-ref="hear"]').replaceWith(this.#hear.el);
    // Pitch and pan fill from the centre, speed from 100%, volume from silence
    this.#faders = [
      createFader(this.#$pitchInput, { origin: 0, $value: this.#$pitchValue }),
      createFader(this.#$speedInput, { origin: 100, $value: this.#$speedValue }),
      createFader(this.#$gainInput, { $value: this.#$gainValue }),
      createFader(this.#$panInput, { origin: 0, $value: this.#$panValue, parse: parsePan })
    ];
    this.#$waveformContainer = this.#$panel.querySelector('[data-ref="waveformContainer"]');

    this.#waveform = createWaveform({
      label: LABEL.PREVIEW_POSITION,
      onSeek: time => this.#onSeek(time)
    });
    this.#$waveformContainer.append(this.#waveform.el);
  }

  onMount() {
    this.#$closeBtn.addEventListener('click', this.#handleClose);
    this.#$pitchInput.addEventListener('input', this.#handlePitchInput);
    this.#$pitchInput.addEventListener('change', this.#handlePitchCommit);
    this.#$speedInput.addEventListener('input', this.#handleSpeedInput);
    this.#$speedInput.addEventListener('change', this.#handleSpeedCommit);
    this.#$gainInput.addEventListener('input', this.#handleGainInput);
    this.#$gainInput.addEventListener('change', this.#handleGainCommit);
    this.#$panInput.addEventListener('input', this.#handlePanInput);
    this.#$panInput.addEventListener('change', this.#handlePanCommit);
    this.#$panel.addEventListener('change', this.#handleFadeChange);
    this.#$playBtn.addEventListener('click', this.#handlePlayClick);
    this.#$applyBtn.addEventListener('click', this.#handleApply);
    this.#$cancelBtn.addEventListener('click', this.#handleCancel);
    this.#$fadesToggle.addEventListener('click', this.#handleFadesToggle);

    if (!this.#isDocked) {
      this.#$header.addEventListener('pointerdown', this.#handleDragStart);
    }
  }

  onDestroy() {
    this.#$closeBtn?.removeEventListener('click', this.#handleClose);
    this.#$pitchInput?.removeEventListener('input', this.#handlePitchInput);
    this.#$pitchInput?.removeEventListener('change', this.#handlePitchCommit);
    this.#$speedInput?.removeEventListener('input', this.#handleSpeedInput);
    this.#$speedInput?.removeEventListener('change', this.#handleSpeedCommit);
    this.#$gainInput?.removeEventListener('input', this.#handleGainInput);
    this.#$gainInput?.removeEventListener('change', this.#handleGainCommit);
    this.#$panInput?.removeEventListener('input', this.#handlePanInput);
    this.#$panInput?.removeEventListener('change', this.#handlePanCommit);
    this.#$panel?.removeEventListener('change', this.#handleFadeChange);
    this.#$playBtn?.removeEventListener('click', this.#handlePlayClick);
    this.#$applyBtn?.removeEventListener('click', this.#handleApply);
    this.#$cancelBtn?.removeEventListener('click', this.#handleCancel);
    this.#$fadesToggle?.removeEventListener('click', this.#handleFadesToggle);
    this.#$header?.removeEventListener('pointerdown', this.#handleDragStart);
    this.#cancelDrag?.();

    this.#waveform?.destroy();
    this.#waveform = null;
    this.#hear?.destroy();
    this.#hear = null;
    this.#faders.forEach(fader => fader.destroy());
    this.#faders = [];
    this.#$panel?.remove();
    super.onDestroy();
  }

  open() {
    this.#$panel?.classList.add('open');
  }

  close() {
    this.#$panel?.classList.remove('open');
  }

  /** @param {import('../../../../ui/waveform/Waveform').WaveformSource | null} source - the clip's audio */
  setWaveformSource(source) {
    this.#waveform?.setSource(source);
    this.#waveform?.setHighlight(0, 0);
  }

  /** @param {number} duration - the clip's length in seconds */
  setWaveformDuration(duration) {
    this.#waveform?.setRange(0, duration);
  }

  /** @param {string} hue - the clip's --clip-hue, its row's (ui clipHue) */
  setClipHue(hue) {
    if (!this.#$panel || this.#$panel.style.getPropertyValue('--clip-hue') === hue) return;

    this.#$panel.style.setProperty('--clip-hue', hue);
    // The waveform reads its colour when it draws
    this.#waveform?.refresh();
  }

  /**
   * The compressor's place in the chain: after the EQ, or before it
   * @param {'afterEq' | 'beforeEq'} place
   */
  setCompressorPlace(place) {
    const { compressor } = this.#$dynamics;
    if (place === 'beforeEq' && compressor.nextElementSibling !== this.#$eq) {
      this.#$eq.before(compressor);
    } else if (place !== 'beforeEq' && this.#$eq.nextElementSibling !== compressor) {
      this.#$eq.after(compressor);
    }
  }

  /**
   * The loudness now, momentary: the clip's and the master's; null while nothing plays
   * @param {{ clip: number | null, master: number | null } | null} level - LUFS
   */
  setLevel(level) {
    const [clip, master] = this.#meters;
    const spoken = (/** @type {number | null} */ lufs) =>
      lufs === null ? '' : `${formatLufs(lufs)} ${LABEL.LEVEL_UNIT}`;
    clip.set(levelShare(level?.clip ?? null), spoken(level?.clip ?? null));
    master.set(levelShare(level?.master ?? null), spoken(level?.master ?? null));
    this.#$levelValue.textContent = formatLufs(level?.clip ?? null);
  }

  /** The clip's audio changed: draw it again */
  refreshWaveform() {
    this.#waveform?.refresh();
  }

  /** @param {number} time - seconds from the clip start */
  setWaveformProgress(time) {
    this.#waveform?.setHighlight(0, time);
  }

  /**
   * Match loudness, after what is heard: "Before −3.3 dB to match"; empty for none
   * @param {string} text
   */
  setMatch(text) {
    this.#matchText = text;
    this.#showHearing();
  }

  #showHearing() {
    this.#$hearing.textContent = this.#matchText
      ? `${this.#hearingText} · ${this.#matchText}`
      : this.#hearingText;
  }

  setState(state) {
    const {
      hasSelection,
      changed = {},
      changes = 0,
      hearing = 'after',
      pitch,
      speed,
      gain,
      pan,
      fades,
      duration = 0,
      clip
    } = state;
    this.#hasSelection = hasSelection;
    // Which clip, and where it plays from; the same two lines without one, so nothing moves
    this.#$clipName.textContent = clip?.name ?? LABEL.INSPECTOR_NO_CLIP;
    this.#$clipSource.textContent = clip?.source || '\u00a0';

    this.#$pitchInput.disabled = !hasSelection;
    this.#$speedInput.disabled = !hasSelection;
    this.#$gainInput.disabled = !hasSelection;
    this.#$panInput.disabled = !hasSelection;
    this.#$fadeIn.disabled = !hasSelection;
    this.#$fadeInCurve.disabled = !hasSelection;
    this.#$fadeOut.disabled = !hasSelection;
    this.#$fadeOutCurve.disabled = !hasSelection;
    this.#$fadesToggle.disabled = !hasSelection;
    this.#$playBtn.disabled = !hasSelection;
    // Changes not kept yet: keep them, or drop them. Always in place, so nothing moves
    this.#$applyBtn.disabled = changes === 0;
    this.#$cancelBtn.disabled = changes === 0;
    this.#$changes.textContent = LABEL.INSPECTOR_CHANGES(changes);
    const marked = { ...changed, fades: changed.fadeIn || changed.fadeOut };
    this.#$changedDots.forEach($dot => ($dot.hidden = !marked[$dot.dataset.changed]));
    // Before and After sound the same until something changes
    this.#hear.setDisabled('before', changes === 0);
    this.#hear.setDisabled('after', changes === 0);
    if (this.#hear.getActive() !== hearing) {
      this.#hear.select(hearing);
    }
    this.#hearingText =
      changes === 0
        ? LABEL.INSPECTOR_HEARING_CLIP
        : hearing === 'before'
          ? LABEL.INSPECTOR_HEARING_BEFORE
          : LABEL.INSPECTOR_HEARING_AFTER;
    this.#showHearing();

    this.#$pitchInput.value = pitch;
    this.#$pitchValue.textContent = formatPitch(pitch);

    this.#$speedInput.value = speed;
    this.#$speedValue.textContent = `${speed}%`;

    this.#$gainInput.value = gain;
    this.#$gainValue.textContent = formatVolume(gain);

    this.#$panInput.value = pan;
    this.#$panValue.textContent = this.#formatPan(pan / 100);
    this.#faders.forEach(fader => fader.sync());

    this.#$fadeIn.value = formatSeconds(fades?.fadeIn ?? 0);
    this.#$fadeOut.value = formatSeconds(fades?.fadeOut ?? 0);
    this.#$fadeInCurve.value = fades?.fadeInCurve ?? 'log';
    this.#$fadeOutCurve.value = fades?.fadeOutCurve ?? 'log';
    this.#$fadesSummary.textContent = summarizeFades(fades);
    // Together the fades fit in the clip: each can take what the other leaves
    this.#$fadeIn.max = formatSeconds(Math.max(0, duration - (fades?.fadeOut ?? 0)));
    this.#$fadeOut.max = formatSeconds(Math.max(0, duration - (fades?.fadeIn ?? 0)));
  }

  setPitchValue(value) {
    this.#$pitchValue.textContent = formatPitch(value);
  }

  setPlayState(isPlaying) {
    const $icon = this.#$playBtn?.querySelector('i');

    if ($icon) {
      setIcon($icon, isPlaying ? 'pause-fill' : 'play-fill');
    }
    this.#$playBtn?.classList.toggle('is-active', isPlaying);
  }

  setLoadingState(isLoading) {
    const $icon = this.#$playBtn?.querySelector('i');

    if ($icon) {
      if (isLoading) {
        setIcon($icon, 'hourglass-split');
        this.#$playBtn.disabled = true;
      } else {
        setIcon($icon, 'play-fill');
        this.#$playBtn.disabled = !this.#hasSelection;
      }
    }
  }

  #handleClose = () => {
    this.#onClose();
  };

  #handlePitchInput = event => {
    this.#onPitchPreview(event.target.value);
  };

  #handlePitchCommit = event => {
    this.#onPitchChange(event.target.value);
  };

  // While dragging only the label moves; the stretch (a full re-render of the audio)
  // runs once, on release, like pitch
  #handleSpeedInput = event => {
    this.#$speedValue.textContent = `${event.target.value}%`;
  };

  #handleSpeedCommit = event => {
    this.#onSpeedChange(event.target.value);
  };

  // While dragging the clip plays the new volume (a preview); the project takes it on release
  #handleGainInput = event => {
    const { value } = event.target;
    this.#$gainValue.textContent = formatVolume(Number(value));
    this.#onGainPreview(value);
  };

  #handleGainCommit = event => {
    this.#onGainChange(event.target.value);
  };

  #handlePanInput = event => {
    const { value } = event.target;
    this.#$panValue.textContent = this.#formatPan(Number(value) / 100);
    this.#onPanPreview(value);
  };

  #handlePanCommit = event => {
    this.#onPanChange(event.target.value);
  };

  /** A fade length or curve set (on commit: typing a length plays nothing until it is done) */
  #handleFadeChange = event => {
    const $field = /** @type {HTMLInputElement | HTMLSelectElement} */ (event.target);
    const key = $field.dataset?.ref;

    if (key === 'fadeIn' || key === 'fadeOut') {
      this.#onFadeChange({ [key]: Math.max(0, Number($field.value) || 0) });
    } else if (key === 'fadeInCurve' || key === 'fadeOutCurve') {
      this.#onFadeChange({ [key]: $field.value });
    }
  };

  /** Opening the fades changes nothing of the clip: it is the view's own */
  #handleFadesToggle = () => {
    const open = this.#$fadesToggle.getAttribute('aria-expanded') !== 'true';
    this.#$fadesToggle.setAttribute('aria-expanded', String(open));
    this.#$fades.hidden = !open;
  };

  #handlePlayClick = () => {
    this.#onPlayClick();
  };

  #handleApply = () => {
    this.#onApply();
  };

  #handleCancel = () => {
    this.#onCancel();
  };

  #handleDragStart = event => {
    if (event.target.closest('button')) {
      return;
    }

    this.#isDragging = true;
    this.#$panel.style.cursor = 'grabbing';

    const rect = this.#$panel.getBoundingClientRect();
    this.#dragOffset.x = event.clientX - rect.left;
    this.#dragOffset.y = event.clientY - rect.top;

    event.preventDefault();
    this.#cancelDrag = startDrag(event, {
      onMove: this.#handleDragMove,
      onEnd: this.#handleDragEnd
    });
  };

  #handleDragMove = event => {
    if (!this.#isDragging) {
      return;
    }

    const posX = event.clientX - this.#dragOffset.x;
    const posY = event.clientY - this.#dragOffset.y;

    const maxX = window.innerWidth - this.#$panel.offsetWidth;
    const maxY = window.innerHeight - this.#$panel.offsetHeight;

    const boundedX = Math.max(0, Math.min(posX, maxX));
    const boundedY = Math.max(0, Math.min(posY, maxY));

    this.#$panel.style.left = `${boundedX}px`;
    this.#$panel.style.top = `${boundedY}px`;
    this.#$panel.style.right = 'auto';
    this.#$panel.style.bottom = 'auto';
  };

  #handleDragEnd = () => {
    if (!this.#isDragging) {
      return;
    }

    this.#isDragging = false;
    this.#cancelDrag = null;
    this.#$panel.style.cursor = '';
  };

  #formatPan(pan) {
    if (pan === 0) return LABEL.PAN_CENTER;
    if (pan < 0) return LABEL.PAN_LEFT(Math.abs(Math.round(pan * 100)));

    return LABEL.PAN_RIGHT(Math.round(pan * 100));
  }
}
