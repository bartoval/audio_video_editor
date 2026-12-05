// @ts-check

import { LABEL, NOTIFY_TYPE } from '../../config/constants';
import { computed, effect, fromStore, signal } from '../../lib/signal';
import audioEngine from '../../services/audioEngine';
import { project } from '../../project';
import { busOf, busesOf, soloed } from '../../project/buses';
import { uiStore } from '../../store';
import { VOLUME_FLOOR, gainToDb } from '../timeline/navigator/inspector/volume';
import { createMixerView } from './view/createMixerView';

/** How fast a meter falls back after a peak, dB a second: a peak stays long enough to read */
const FALL = 20;

/**
 * A channel's peak as the meter shows it: the new one, or the last falling; null: silence
 * @param {number | null} shown - dB
 * @param {number} peak - linear
 * @param {number} seconds - since the last frame
 */
const fallen = (shown, peak, seconds) => {
  const fell = shown === null ? VOLUME_FLOOR : shown - FALL * seconds;
  const level = Math.max(gainToDb(peak), fell);
  return level <= VOLUME_FLOOR ? null : level;
};

/**
 * The Mixer (ADR 018 §3): a strip per bus of the project, Master last. A fader, Mute, a name
 * and a bus added or removed are commands, one undo step each; Solo is the session's (uiStore),
 * resolved by the mix, never saved. The drawer opens from the transport.
 */
export default class MixerPresenter {
  #view;
  /** What each bus plays now, by id: read from the engine once a frame while the drawer is open */
  #levels = signal(/** @type {Record<string, import('./view/createMixerView').Level>} */ ({}));
  #frame = 0;
  #last = 0;
  /** @type {() => void} */
  #unwatch;

  /** @param {HTMLElement} $parent */
  constructor($parent) {
    const current = fromStore(project, () => project.getProject());
    const solo = fromStore(uiStore, () => uiStore.getState().soloBuses);
    const open = fromStore(uiStore, () => uiStore.getState().mixerOpen);
    this.#view = createMixerView($parent, {
      buses: computed(() => busesOf(current.get())),
      solo,
      // As the mix resolves it: a soloed bus, what feeds it and what it feeds are heard
      heard: computed(() => soloed(current.get(), solo.get())?.buses ?? null),
      open,
      levels: this.#levels,
      onAdd: () => this.#add(),
      onClose: () => uiStore.actions.setMixerOpen(false),
      onGain: (busId, gain) => this.#execute({ type: 'bus.setGain', busId, gain }),
      onMute: busId =>
        this.#execute({
          type: 'bus.setMuted',
          busId,
          muted: !busOf(project.getProject(), busId)?.muted
        }),
      onSolo: busId =>
        uiStore.actions.setSolo(busId, !uiStore.getState().soloBuses.includes(busId)),
      onRename: (busId, name) => this.#execute({ type: 'bus.rename', busId, name }),
      onRemove: busId => this.#remove(busId),
      onIcon: (busId, icon) => this.#execute({ type: 'bus.setIcon', busId, ...(icon && { icon }) })
    });
    // Meters move only while they can be seen
    this.#unwatch = effect(() => (open.get() ? this.#meter() : this.#stopMeters()));
  }

  /** The meters, once a frame: each bus's peaks since the last read, falling between peaks */
  #meter() {
    this.#last = performance.now();
    const read = () => {
      const now = performance.now();
      const seconds = (now - this.#last) / 1000;
      this.#last = now;
      const shown = this.#levels.peek();
      this.#levels.set(
        Object.fromEntries(
          Object.entries(audioEngine.levels()).map(([id, { peakLeft, peakRight }]) => {
            const [left, right] = shown[id] ?? [null, null];
            return [id, [fallen(left, peakLeft, seconds), fallen(right, peakRight, seconds)]];
          })
        )
      );
      this.#frame = requestAnimationFrame(read);
    };
    this.#frame = requestAnimationFrame(read);
  }

  #stopMeters() {
    cancelAnimationFrame(this.#frame);
    this.#levels.set({});
  }

  /** A new bus, before the returns and Master, named by its place */
  #add() {
    const count = busesOf(project.getProject()).filter(bus => bus.kind === 'bus').length;
    this.#execute({
      type: 'bus.add',
      bus: { name: LABEL.BUS_NAME(count + 1), kind: 'bus' }
    });
  }

  /**
   * A bus goes, and its solo with it: what went to it goes where it went
   * @param {string} busId
   */
  #remove(busId) {
    if (this.#execute({ type: 'bus.remove', busId })) uiStore.actions.setSolo(busId, false);
  }

  /**
   * A command; refused, it says why
   * @param {import('../../project/commands/helpers').Command} command
   * @returns {boolean} it ran
   */
  #execute(command) {
    const result = project.execute(command);
    if (!result.ok) uiStore.actions.pushToast({ type: NOTIFY_TYPE.WARNING, msg: result.error });

    return result.ok;
  }

  destroy() {
    this.#unwatch();
    this.#stopMeters();
    this.#view.destroy();
  }
}
