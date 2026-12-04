// @ts-check

import { ZoneView } from '../../../core/zones';
import { icon } from '../../../../ui';
import { LABEL } from '../../../../config/constants';

/**
 * TrackView - extends ZoneView with audio track rendering
 */
export default class TrackView extends ZoneView {
  constructor($parent, config = {}) {
    super($parent, config);
    this.$content = null;
    this.$label = null;
  }

  template() {
    const { id, groupId } = this._config;

    return `
      <div class="zone track-content surface surface--clip" data-zone-group="${groupId}" data-zone-id="${id}" data-testid="track-item">
        <div data-ref="content" class="zone-content" data-zone-id="${id}"></div>
        <div data-ref="label" class="track-label">
          <span data-ref="muted" class="track-label__muted" hidden>${icon('volume-mute-fill')}</span>
          <span data-ref="labelText"></span>
        </div>
        <div data-ref="gainIndicator" class="track-gain-indicator" hidden></div>
      </div>
    `;
  }

  render() {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = this.template();
    this.$root = wrapper.firstElementChild;
    this.$parent.appendChild(this.$root);

    this.$content = this.$root.querySelector('[data-ref="content"]');
    this.$label = this.$root.querySelector('[data-ref="label"]');
    this.$labelText = this.$root.querySelector('[data-ref="labelText"]');
    this.$muted = this.$root.querySelector('[data-ref="muted"]');
    this.$gainIndicator = this.$root.querySelector('[data-ref="gainIndicator"]');
  }

  /** Update track with state */
  update(state) {
    this._updateStyle(state);
    this.#updateLabel(state.label);
  }

  /** Partial update on state change */
  patch(changes, state) {
    super.patch(changes, state);

    if (changes.label !== undefined) {
      this.#updateLabel(state.label);
    }

    if (changes.gain !== undefined) {
      this.#updateGainIndicator(state.gain);
    }
  }

  #updateLabel(label) {
    const text = label || '';
    this.$labelText.textContent = text;
    this.$label.dataset.tooltip = text;
  }

  /**
   * A muted clip plays nothing: its waveform fades and the label shows the crossed speaker
   * @param {boolean} muted
   */
  setMuted(muted) {
    this.$root.classList.toggle('is-muted', muted);
    this.$muted.hidden = !muted;
    this.$label.dataset.tooltip = muted
      ? LABEL.CLIP_MUTED(this.$labelText.textContent)
      : this.$labelText.textContent;
  }

  /** Below full volume, a shade from the top as deep as the volume is low */
  #updateGainIndicator(gain) {
    this.$gainIndicator.hidden = gain >= 1;
    this.$gainIndicator.style.height = `${Math.max(0, 1 - gain) * 100}%`;
  }

  /** Get content container for controllers */
  getContent() {
    return this.$content;
  }

  /** Add selected state */
  select() {
    this.$root.classList.add('is-selected');
  }

  /** Remove selected state */
  deselect() {
    this.$root.classList.remove('is-selected');
  }

  /** Update label position to stay visible */
  updateStickyLabel(posX) {
    const trackLeft = this.$root.offsetLeft;
    const trackWidth = this.$root.offsetWidth;
    const labelWidth = this.$label.offsetWidth;

    const labelOffset = Math.max(0, posX - trackLeft);
    const maxOffset = trackWidth - labelWidth - 16;

    this.$label.style.left = `${Math.min(labelOffset + 8, maxOffset)}px`;
  }
}
