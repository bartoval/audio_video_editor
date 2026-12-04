import { View, formatDuration } from '../../../../lib';
import { createWaveform, icon, setIcon, startDrag } from '../../../../ui';
import { LABEL } from '../../../../config/constants';

/** Seconds as the fade fields show them */
const formatSeconds = seconds => String(Math.round(seconds * 100) / 100);

/**
 * A fade's length (seconds) and curve
 * @param {'in' | 'out'} side
 * @param {string} label
 */
const fadeRow = (side, label) => {
  const ref = side === 'in' ? 'fadeIn' : 'fadeOut';

  return `
    <div class="inspector-row-inline">
      <label class="inspector-label-inline" for="inspector-${ref}">${label}</label>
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
  `;
};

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
  #$trackInfo = null;
  #$clipName = null;
  #$clipSource = null;
  #$eq = null;
  #$playBtn = null;
  #$applyBtn = null;
  #$cancelBtn = null;
  #$waveformContainer = null;
  #waveform = null;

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
          <span class="inspector-clip__name" data-ref="clipName">${LABEL.INSPECTOR_NO_CLIP}</span>
          <small class="inspector-clip__source" data-ref="clipSource">&nbsp;</small>
        </div>
        <div class="inspector-body">
          <div class="inspector-section">
            <div class="inspector-player">
              <button data-ref="playBtn" class="button button--primary button--icon button--lg inspector-play-btn" disabled aria-label="${LABEL.PLAY_PREVIEW}">
                ${icon('play-fill')}
              </button>
              <div data-ref="waveformContainer" class="inspector-waveform-container"></div>
            </div>
          </div>
          <div class="inspector-section">
            <div class="inspector-row-inline">
              <label class="inspector-label-inline">${LABEL.PITCH}</label>
              <input data-ref="pitch" type="range" class="slider inspector-range" min="-12" max="12" value="0" disabled>
              <span data-ref="pitchValue" class="inspector-value">0</span>
            </div>
            <div class="inspector-row-inline">
              <label class="inspector-label-inline">${LABEL.SPEED}</label>
              <input data-ref="speed" type="range" class="slider inspector-range" min="50" max="200" value="100" disabled>
              <span data-ref="speedValue" class="inspector-value">100%</span>
            </div>
            <div class="inspector-row-inline">
              <label class="inspector-label-inline">${LABEL.VOLUME}</label>
              <input data-ref="gain" type="range" class="slider inspector-range" min="0" max="100" value="100" disabled>
              <span data-ref="gainValue" class="inspector-value">100%</span>
            </div>
            <div class="inspector-row-inline">
              <label class="inspector-label-inline">${LABEL.PAN}</label>
              <input data-ref="pan" type="range" class="slider inspector-range" min="-100" max="100" value="0" disabled>
              <span data-ref="panValue" class="inspector-value">${LABEL.PAN_CENTER}</span>
            </div>
            ${fadeRow('in', LABEL.FADE_IN)}
            ${fadeRow('out', LABEL.FADE_OUT)}
          </div>
          <div data-ref="eq"></div>
          <div data-ref="trackInfo"></div>
        </div>
        <!-- Every change of the clip, the EQ's too, is kept or dropped here -->
        <div class="inspector-actions" data-ref="actions">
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
    this.#$trackInfo = this.#$panel.querySelector('[data-ref="trackInfo"]');
    this.#$clipName = this.#$panel.querySelector('[data-ref="clipName"]');
    this.#$clipSource = this.#$panel.querySelector('[data-ref="clipSource"]');
    this.#$trackInfo.replaceChildren(this.#createTrackInfo(null));
    this.#$eq = this.#$panel.querySelector('[data-ref="eq"]');
    this.#$playBtn = this.#$panel.querySelector('[data-ref="playBtn"]');
    this.#$applyBtn = this.#$panel.querySelector('[data-ref="applyBtn"]');
    this.#$cancelBtn = this.#$panel.querySelector('[data-ref="cancelBtn"]');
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
    this.#$header?.removeEventListener('pointerdown', this.#handleDragStart);
    this.#cancelDrag?.();

    this.#waveform?.destroy();
    this.#waveform = null;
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

  /** The clip's audio changed: draw it again */
  refreshWaveform() {
    this.#waveform?.refresh();
  }

  /** @param {number} time - seconds from the clip start */
  setWaveformProgress(time) {
    this.#waveform?.setHighlight(0, time);
  }

  setState(state) {
    const {
      hasSelection,
      hasDraft = false,
      pitch,
      speed,
      gain,
      pan,
      fades,
      trackInfo,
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
    this.#$playBtn.disabled = !hasSelection;
    // Changes not kept yet: keep them, or drop them. Always in place, so nothing moves
    this.#$applyBtn.disabled = !hasDraft;
    this.#$cancelBtn.disabled = !hasDraft;

    this.#$pitchInput.value = pitch;
    this.#$pitchValue.textContent = pitch;

    this.#$speedInput.value = speed;
    this.#$speedValue.textContent = `${speed}%`;

    this.#$gainInput.value = gain;
    this.#$gainValue.textContent = `${gain}%`;

    this.#$panInput.value = pan;
    this.#$panValue.textContent = this.#formatPan(pan / 100);

    this.#$fadeIn.value = formatSeconds(fades?.fadeIn ?? 0);
    this.#$fadeOut.value = formatSeconds(fades?.fadeOut ?? 0);
    this.#$fadeInCurve.value = fades?.fadeInCurve ?? 'log';
    this.#$fadeOutCurve.value = fades?.fadeOutCurve ?? 'log';
    // Together the fades fit in the clip: each can take what the other leaves
    const length = trackInfo?.duration ?? 0;
    this.#$fadeIn.max = formatSeconds(Math.max(0, length - (fades?.fadeOut ?? 0)));
    this.#$fadeOut.max = formatSeconds(Math.max(0, length - (fades?.fadeIn ?? 0)));

    // The same rows with or without a clip, so nothing moves
    this.#$trackInfo.replaceChildren(this.#createTrackInfo(trackInfo));
  }

  setPitchValue(value) {
    this.#$pitchValue.textContent = value;
  }

  setPlayState(isPlaying) {
    const $icon = this.#$playBtn?.querySelector('i');

    if ($icon) {
      setIcon($icon, isPlaying ? 'pause-fill' : 'play-fill');
    }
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
    this.#$gainValue.textContent = `${value}%`;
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

  /** @param {{ duration: number, start: number, end: number } | null} info */
  #createTrackInfo(info) {
    const none = '—';
    const time = (/** @type {number | undefined} */ seconds) =>
      info ? formatDuration(seconds ?? 0) : none;
    const $fragment = document.createDocumentFragment();

    $fragment.appendChild(this.#createInfoRow(LABEL.CLIP_DURATION, time(info?.duration), 'code'));
    $fragment.appendChild(this.#createInfoRow(LABEL.CLIP_START, time(info?.start), 'code'));
    $fragment.appendChild(this.#createInfoRow(LABEL.CLIP_END, time(info?.end), 'code'));

    return $fragment;
  }

  #createInfoRow(labelText, valueText, valueTag = 'span') {
    const $row = document.createElement('div');
    $row.className = 'inspector-info-row';

    const $label = document.createElement('span');
    $label.className = 'inspector-info-label';
    $label.textContent = labelText;

    const $value = document.createElement(valueTag);
    $value.className = 'inspector-info-value';
    $value.textContent = valueText;

    $row.appendChild($label);
    $row.appendChild($value);

    return $row;
  }
}
