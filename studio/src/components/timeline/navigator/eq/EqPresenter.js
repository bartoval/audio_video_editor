// @ts-check

import { EQ_LIMITS, FLAT_CUT_Q, createBand, createEq, hasGain } from '../../../../project/eq';
import { eqResponse } from '../../../../lib/audio/eq';
import { computed, effect, signal, untracked } from '../../../../lib/signal';
import { clamp } from '../../../../lib/utils/animation';
import { createEqView } from './createEqView';

/**
 * @typedef {import('../../../../project/eq').Eq} Eq
 * @typedef {import('../../../../project/eq').EqBand} EqBand
 *
 * @typedef {Object} EqInputs
 * @property {import('../../../../lib/signal').ReadonlySignal<string | null>} clipId - the
 *   selected clip, null for none
 * @property {import('../../../../lib/signal').ReadonlySignal<Eq | null>} eq - its EQ with the
 *   Inspector's draft over it; null: it has none
 * @property {import('../../../../lib/signal').ReadonlySignal<boolean>} changed - the EQ is not
 *   the project's: a change in the draft
 * @property {import('../../../../lib/signal').ReadonlySignal<boolean>} playing - something of
 *   the clip plays: the spectrum is drawn
 * @property {(eq: Eq) => void} onHear - a band being dragged, heard at once
 * @property {(eq: Eq | null) => void} onChange - a finished change, for the Inspector's draft
 * @property {(band: EqBand | null) => void} onListen - hear only this band, or all again
 * @property {(frequencies: number[]) => number[] | null} readSpectrum - the level of what the
 *   clip plays now at each frequency, dB; null when it does not play
 * @property {import('../../../../lib/signal').ReadonlySignal<string | null>} opened - the
 *   Inspector's open slot: one at a time (ADR 017)
 * @property {(slot: string | null) => void} onOpen - open a slot, or none
 */

/**
 * A band's new values, within what the EQ can play: whole hertz, tenths of a decibel
 * @param {Partial<EqBand>} fields
 * @returns {Partial<EqBand>}
 */
const fit = ({ frequency, gain, q, ...rest }) => ({
  ...rest,
  ...(frequency !== undefined && {
    frequency: Math.round(clamp(frequency, EQ_LIMITS.MIN_FREQUENCY, EQ_LIMITS.MAX_FREQUENCY))
  }),
  ...(gain !== undefined && {
    gain: Math.round(clamp(gain, EQ_LIMITS.MIN_GAIN, EQ_LIMITS.MAX_GAIN) * 10) / 10
  }),
  ...(q !== undefined && { q: Math.round(clamp(q, EQ_LIMITS.MIN_Q, EQ_LIMITS.MAX_Q) * 100) / 100 })
});

/**
 * @param {Eq} eq
 * @param {number} index
 * @param {Partial<EqBand>} fields
 * @returns {Eq}
 */
const withBand = (eq, index, fields) => ({
  ...eq,
  bands: eq.bands.map((band, i) => (i === index ? { ...band, ...fields } : band))
});

/**
 * The EQ of the selected clip, in the Inspector (ADR 014). A clip without one shows a new,
 * flat EQ, as if nothing were done: moving a point gives it one, Reset takes it away. It
 * follows the clip and its EQ (signals), so it changes only when they do. A band being dragged
 * is heard at once (onHear); a finished change goes to the Inspector's draft (onChange), kept
 * by Apply changes like the clip's other settings.
 */
export default class EqPresenter {
  /** @type {EqInputs} */
  #inputs;
  /** A band being dragged, shown and heard over the clip's EQ */
  /** @type {import('../../../../lib/signal').Signal<Eq | null>} */
  #dragged = signal(/** @type {Eq | null} */ (null));
  /** @type {import('../../../../lib/signal').ReadonlySignal<Eq>} */
  #shown;
  /** @type {import('../../../../lib/signal').Signal<number | null>} */
  #selected = signal(/** @type {number | null} */ (null));
  /** @type {Array<() => void>} */
  #disposers;
  /** @type {ReturnType<typeof createEqView>} */
  #view;

  /**
   * @param {HTMLElement} $parent
   * @param {EqInputs} inputs
   */
  constructor($parent, inputs) {
    this.#inputs = inputs;
    const { clipId, eq } = inputs;
    this.#shown = computed(() => this.#dragged.get() ?? eq.get() ?? createEq());

    this.#disposers = [
      // Another clip: nothing selected, nothing heard alone
      effect(() => {
        clipId.get();
        untracked(() => {
          this.#selected.set(null);
          inputs.onListen(null);
        });
      }),
      // The EQ changed (a release, undo, another clip): a drag over the old one is gone
      effect(() => {
        const current = eq.get() ?? createEq();
        untracked(() => {
          this.#dragged.set(null);
          if ((this.#selected.peek() ?? -1) >= current.bands.length) this.#selected.set(null);
        });
      })
    ];

    this.#view = createEqView($parent, {
      eq: this.#shown,
      edited: computed(() => eq.get() !== null),
      changed: inputs.changed,
      open: computed(() => inputs.opened.get() === 'eq'),
      onToggle: () => inputs.onOpen(inputs.opened.peek() === 'eq' ? null : 'eq'),
      enabled: computed(() => clipId.get() !== null),
      playing: inputs.playing,
      selected: this.#selected,
      spectrum: { read: frequencies => inputs.readSpectrum(frequencies) },
      onSelect: index => this.#selected.set(index),
      onBandMove: (index, to) => this.#move(index, to),
      onBandChange: (index, fields) => this.#drag(index, fields),
      onBandCommit: () => this.#release(),
      onBandToggle: index => this.#edit(eq => withBand(eq, index, { on: !eq.bands[index].on })),
      onBandType: (index, type) =>
        this.#edit(eq =>
          withBand(eq, index, {
            type,
            // A cut starts without a resonance peak
            ...((type === 'highpass' || type === 'lowpass') && { q: FLAT_CUT_Q })
          })
        ),
      onAddBand: (frequency, gain) => this.#addBand(frequency, gain),
      onRemoveBand: index => this.#removeBand(index),
      onListen: index => inputs.onListen(index === null ? null : this.#shown.peek().bands[index]),
      onBypass: () => this.#edit(eq => ({ ...eq, on: !eq.on })),
      onReset: () => {
        this.#selected.set(null);
        inputs.onChange(null);
      }
    });
  }

  destroy() {
    this.#disposers.forEach(dispose => dispose());
    this.#view.destroy();
  }

  /** @param {(eq: Eq) => Eq} change */
  #edit(change) {
    this.#inputs.onChange(change(this.#shown.peek()));
  }

  /**
   * A band moved: shown and heard at once
   * @param {number} index
   * @param {Partial<EqBand>} fields
   */
  #drag(index, fields) {
    const eq = this.#shown.peek();
    if (!eq.bands[index]) return;

    const dragged = withBand(eq, index, fit(fields));
    this.#dragged.set(dragged);
    this.#inputs.onHear(dragged);
  }

  /**
   * A point dragged to a frequency and a level of the curve: the band's gain is what puts the
   * curve there, with what the other bands add at that frequency
   * @param {number} index
   * @param {{ frequency: number, level?: number }} to
   */
  #move(index, { frequency, level }) {
    const eq = this.#shown.peek();
    const band = eq.bands[index];
    if (!band) return;

    if (level === undefined || !hasGain(band.type) || !band.on) {
      this.#drag(index, { frequency });
      return;
    }

    const others = { on: true, bands: eq.bands.filter((_, i) => i !== index) };
    const [around] = eqResponse(others, [frequency]);
    // At its own frequency a peak adds its whole gain, a shelf half of it
    const share = band.type === 'peaking' ? 1 : 0.5;
    this.#drag(index, { frequency, gain: (level - around) / share });
  }

  /** The drag ends: its EQ goes to the draft, which shows it from then on */
  #release() {
    const dragged = this.#dragged.peek();
    if (!dragged) return;

    this.#inputs.onChange(dragged);
    this.#dragged.set(null);
  }

  /**
   * A new band where the curve was double-clicked, kept in frequency order and selected
   * @param {number} frequency
   * @param {number} gain
   */
  #addBand(frequency, gain) {
    const eq = this.#shown.peek();
    if (eq.bands.length >= EQ_LIMITS.MAX_BANDS) return;

    const band = { ...createBand(0), ...fit({ frequency, gain }) };
    const at = eq.bands.findIndex(other => other.frequency > band.frequency);
    const index = at === -1 ? eq.bands.length : at;
    const bands = [...eq.bands];
    bands.splice(index, 0, /** @type {EqBand} */ (band));

    this.#selected.set(index);
    this.#inputs.onChange({ ...eq, bands });
  }

  /** @param {number} index */
  #removeBand(index) {
    const eq = this.#shown.peek();
    if (eq.bands.length <= 1) return;

    this.#selected.set(null);
    this.#inputs.onListen(null);
    this.#inputs.onChange({ ...eq, bands: eq.bands.filter((_, i) => i !== index) });
  }
}
