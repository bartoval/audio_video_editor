// @ts-check

import { computed, effect } from '../../../lib/signal';
import { LABEL } from '../../../config/constants';
import { ELEMENT_ID } from '../../../config/ui';
import { icon } from '../../../ui';
import { createBusStripView } from './createBusStripView';

/**
 * @typedef {import('../../../project/buses').Bus} Bus
 * @typedef {import('./createBusStripView').Level} Level
 * @typedef {import('../../../lib/signal').ReadonlySignal<any>} AnySignal
 *
 * @typedef {Object} MixerViewOptions
 * @property {import('../../../lib/signal').ReadonlySignal<Bus[]>} buses - in the Mixer's
 *   order, Master last
 * @property {import('../../../lib/signal').ReadonlySignal<string[]>} solo - soloed bus ids
 * @property {import('../../../lib/signal').ReadonlySignal<Set<string> | null>} heard - buses a
 *   solo leaves heard; null: no solo
 * @property {import('../../../lib/signal').ReadonlySignal<boolean>} open
 * @property {import('../../../lib/signal').ReadonlySignal<Record<string, Level>>} levels - what
 *   each bus plays now, by id
 * @property {() => void} onAdd
 * @property {() => void} onClose
 * @property {(busId: string, gain: number) => boolean} onGain - false: the project refused it
 * @property {(busId: string) => void} onMute
 * @property {(busId: string) => void} onSolo
 * @property {(busId: string, name: string) => void} onRename
 * @property {(busId: string) => void} onRemove
 * @property {(busId: string, icon: import('../../../project/buses').BusIcon | null) => void} onIcon
 */

/** @type {Level} */
const SILENT = [null, null];

/**
 * The Mixer's drawer under the timeline (ADR 018 §3): its head (its name, add a bus, close) and
 * a strip per bus in the project's order, Master last. Closed, it takes no room.
 * @param {HTMLElement} $parent
 * @param {MixerViewOptions} options
 */
export function createMixerView($parent, options) {
  const { buses, solo, heard, open, levels } = options;
  const el = document.createElement('section');
  el.className = 'mixer surface surface--window reveal';
  el.id = ELEMENT_ID.MIXER;
  el.setAttribute('aria-labelledby', ELEMENT_ID.MIXER_TITLE);
  el.hidden = true;
  el.innerHTML = `
    <div class="mixer__head">
      <h2 class="mixer__title" id="${ELEMENT_ID.MIXER_TITLE}">${LABEL.MIXER}</h2>
      <button type="button" class="button button--sm" data-ref="add" data-tooltip="${LABEL.MIXER_ADD_BUS_HINT}">${icon('plus-lg')}<span>${LABEL.MIXER_ADD_BUS}</span></button>
      <span class="mixer__note" data-ref="note"></span>
      <button type="button" class="button button--ghost button--icon button--sm" data-ref="close" aria-label="${LABEL.MIXER_CLOSE}" data-tooltip="${LABEL.MIXER_CLOSE}">${icon('x-lg')}</button>
    </div>
    <div class="mixer__strips" role="group" aria-label="${LABEL.MIXER_STRIPS}" data-ref="strips"></div>
  `;
  $parent.append(el);

  const $ = (/** @type {string} */ ref) =>
    /** @type {HTMLElement} */ (el.querySelector(`[data-ref="${ref}"]`));
  const $add = $('add');
  const $close = $('close');
  const $note = $('note');
  const $strips = $('strips');

  /** @type {Map<string, ReturnType<typeof createBusStripView>>} */
  const strips = new Map();

  /** @param {string} id */
  const addStrip = id => {
    /** @type {Bus} the bus as last seen: a strip outlives its bus until the list drops it */
    let last = /** @type {Bus} */ (buses.peek().find(bus => bus.id === id));
    const bus = computed(() => (last = buses.get().find(each => each.id === id) ?? last));
    const soloed = computed(() => solo.get().includes(id));

    return createBusStripView($strips, {
      bus,
      soloed,
      silenced: computed(() => !(heard.get()?.has(id) ?? true)),
      level: computed(() => levels.get()[id] ?? SILENT),
      onGain: gain => options.onGain(id, gain),
      onMute: () => options.onMute(id),
      onSolo: () => options.onSolo(id),
      onRename: name => options.onRename(id, name),
      onRemove: () => options.onRemove(id),
      onIcon: carried => options.onIcon(id, carried)
    });
  };

  $add.addEventListener('click', options.onAdd);
  $close.addEventListener('click', options.onClose);

  const disposers = [
    effect(() => {
      el.hidden = !open.get();
    }),
    // A strip per bus, in their order: kept while its bus stays, so a drag is never cut short
    effect(() => {
      const list = buses.get();
      const ids = new Set(list.map(bus => bus.id));
      strips.forEach((strip, id) => {
        if (ids.has(id)) return;
        strip.destroy();
        strips.delete(id);
      });
      /** @type {Element | null} */
      let $before = null;
      list.forEach(({ id }) => {
        const strip = strips.get(id) ?? addStrip(id);
        strips.set(id, strip);
        // Moved only when out of place: moving a node takes the focus from it
        if (strip.el.previousElementSibling !== $before) {
          if ($before) $before.after(strip.el);
          else $strips.prepend(strip.el);
        }
        $before = strip.el;
      });
      $note.textContent = list.length === 1 ? LABEL.MIXER_EMPTY : '';
    })
  ];

  return {
    el,
    destroy() {
      disposers.forEach(dispose => dispose());
      $add.removeEventListener('click', options.onAdd);
      $close.removeEventListener('click', options.onClose);
      strips.forEach(strip => strip.destroy());
      strips.clear();
      el.remove();
    }
  };
}
