// @ts-check

import { effect } from '../../../lib/signal';
import { DB_STEP } from '../../../lib/utils/format';
import { LABEL } from '../../../config/constants';
import { createFader, createMenu, icon, setIcon } from '../../../ui';
import {
  MASTER_CEILING,
  VOLUME_CEILING,
  VOLUME_FLOOR,
  dbToGain,
  formatVolume,
  gainToDb,
  parseVolume
} from '../../../lib/audio/volume';

/**
 * @typedef {import('../../../project/buses').Bus} Bus
 * @typedef {import('../../../project/buses').BusIcon} BusIcon
 * @typedef {[number | null, number | null]} Level - each channel's peak, dB; null: silence
 * @typedef {import('../../../lib/signal').ReadonlySignal<boolean>} Flag
 *
 * @typedef {Object} BusStripOptions
 * @property {import('../../../lib/signal').ReadonlySignal<Bus>} bus
 * @property {Flag} soloed - this bus is soloed
 * @property {Flag} silenced - a solo leaves this bus unheard
 * @property {import('../../../lib/signal').ReadonlySignal<Level>} level - what it plays now
 * @property {(gain: number) => boolean} onGain - the fader let go: a linear gain; false: the
 *   project refused it
 * @property {() => void} onMute
 * @property {() => void} onSolo
 * @property {(name: string) => void} onRename
 * @property {() => void} onRemove
 * @property {(icon: BusIcon | null) => void} onIcon - what the bus carries; null: none
 */

/** The strip's menu: Master has none */
const MENU_ITEMS = [
  { id: 'rename', label: LABEL.BUS_RENAME },
  { id: 'remove', label: LABEL.BUS_REMOVE, danger: true }
];

/** What a bus carries, as an icon; a bus that says nothing, and Master, have their own */
/** @type {Record<BusIcon, string>} */
const ICON_OF = {
  voice: 'mic',
  drums: 'drum',
  bass: 'bass-clef',
  guitar: 'guitar',
  keys: 'piano',
  other: 'music-note-beamed',
  fx: 'magic'
};
const BUS_ICON = 'sliders';
const MASTER_ICON = 'speaker';
const NONE = 'none';

/** The icons to pick from: a bus's own, then what it can carry */
const ICON_ITEMS = [
  { id: NONE, label: LABEL.BUS_ICON_NONE, icon: BUS_ICON },
  /** @type {const} */ ({ type: 'divider' }),
  ...Object.entries(ICON_OF).map(([id, name]) => ({
    id,
    label: LABEL.BUS_ICONS[/** @type {BusIcon} */ (id)],
    icon: name
  }))
];

/** Marks beside the fader, in dB, on its own axis: the meter beside them reads on it too */
const MARKS = [
  ...[12, 0, -12, -24, -36, -48].map(db => ({
    at: db,
    label: db > 0 ? `+${db}` : db < 0 ? `−${-db}` : '0'
  })),
  { at: VOLUME_FLOOR, label: '−∞' }
];

/**
 * One bus in the Mixer (ADR 018 §3): its name, its fader standing, its level in dB, Mute and
 * Solo. A drag is seen at once and sent on release; a bus another solo leaves unheard is dimmed.
 * Master has no menu: it cannot be renamed or removed.
 * @param {HTMLElement} $parent
 * @param {BusStripOptions} options
 */
export function createBusStripView($parent, options) {
  const { bus, soloed, silenced, level } = options;
  const { id, kind } = bus.peek();
  const master = kind === 'master';
  const inputId = `mixer-strip-${id}`;
  // Master comes after its limiter: it only turns down (ADR 028)
  const ceiling = master ? MASTER_CEILING : VOLUME_CEILING;
  const el = document.createElement('section');
  el.className = `mixer-strip surface surface--card${master ? ' mixer-strip--master' : ''}`;
  el.innerHTML = `
    ${
      master
        ? `<span class="mixer-strip__icon" data-ref="icon">${icon(MASTER_ICON, { size: 'xl' })}</span>`
        : `<button type="button" class="button button--ghost button--icon button--lg mixer-strip__icon" data-ref="icon">${icon(BUS_ICON, { size: 'xl' })}</button>`
    }
    <div class="mixer-strip__head">
      <span class="mixer-strip__name" data-ref="name"></span>
      ${
        master
          ? ''
          : `<button type="button" class="button button--ghost button--icon button--sm" data-ref="menu">${icon('three-dots')}</button>`
      }
    </div>
    <div class="mixer-strip__fader">
      <input id="${inputId}" data-ref="fader" type="range" class="slider" min="${VOLUME_FLOOR}" max="${ceiling}" step="${DB_STEP}">
    </div>
    <span class="mixer-strip__value" data-ref="value"></span>
    <div class="mixer-strip__keys">
      <button type="button" class="button button--sm button--tinted mixer-strip__key mixer-strip__key--mute" data-ref="mute">${LABEL.BUS_MUTE}</button>
      <button type="button" class="button button--sm button--tinted mixer-strip__key mixer-strip__key--solo" data-ref="solo">${LABEL.BUS_SOLO}</button>
    </div>
  `;
  $parent.append(el);

  const $ = (/** @type {string} */ ref) =>
    /** @type {HTMLElement} */ (el.querySelector(`[data-ref="${ref}"]`));
  const $name = $('name');
  const $fader = /** @type {HTMLInputElement} */ ($('fader'));
  const $value = $('value');
  const $mute = $('mute');
  const $solo = $('solo');
  const $menu = /** @type {HTMLButtonElement | null} */ (el.querySelector('[data-ref="menu"]'));
  const $icon = $('icon');
  const fader = createFader($fader, {
    origin: 0,
    $value,
    parse: parseVolume,
    vertical: true,
    scale: MARKS.filter(mark => mark.at <= ceiling),
    channels: 2
  });

  /** @param {number} gain - the bus's, shown on the fader and as its level */
  const showGain = gain => {
    $fader.value = String(gainToDb(gain));
    $value.textContent = formatVolume(gainToDb(gain));
    fader.sync();
  };

  /** Seen while it moves; the bus changes once it is let go, or the fader goes back */
  const onInput = () => ($value.textContent = formatVolume(Number($fader.value)));
  const onChange = () => {
    if (!options.onGain(dbToGain(Number($fader.value)))) showGain(bus.peek().gain);
  };
  $fader.addEventListener('input', onInput);
  $fader.addEventListener('change', onChange);
  $mute.addEventListener('click', options.onMute);
  $solo.addEventListener('click', options.onSolo);

  /** The name becomes a field: Enter or leaving it renames, Escape keeps the name */
  const rename = () => {
    const $entry = document.createElement('input');
    $entry.type = 'text';
    $entry.className = 'input input--sm mixer-strip__entry';
    $entry.value = bus.peek().name;
    $entry.setAttribute('aria-label', LABEL.BUS_NAME_FIELD);
    $name.replaceWith($entry);
    $entry.focus();
    $entry.select();

    let done = false;
    /** Typing ends: the menu takes the focus back only when the keyboard ended it */
    const finish = (/** @type {boolean} */ keep, /** @type {boolean} */ refocus) => {
      if (done) return;
      done = true;
      $entry.replaceWith($name);
      const name = $entry.value.trim();
      if (keep && name && name !== bus.peek().name) options.onRename(name);
      if (refocus) $menu?.focus();
    };
    $entry.addEventListener('keydown', event => {
      if (event.key !== 'Enter' && event.key !== 'Escape') return;
      // The field's own: Escape does not also put the tool down
      event.preventDefault();
      finish(event.key === 'Enter', true);
    });
    $entry.addEventListener('blur', () => finish(true, false));
  };

  const menu = $menu
    ? createMenu({
        anchor: $menu,
        label: LABEL.BUS_MENU(bus.peek().name),
        items: () => MENU_ITEMS,
        onSelect: item => (item === 'rename' ? rename() : options.onRemove())
      })
    : null;
  const iconMenu = master
    ? null
    : createMenu({
        anchor: /** @type {HTMLButtonElement} */ ($icon),
        label: LABEL.BUS_ICON_HINT(bus.peek().name),
        items: () => ICON_ITEMS,
        onSelect: id => options.onIcon(id === NONE ? null : /** @type {BusIcon} */ (id))
      });
  if (!master) $name.addEventListener('dblclick', rename);

  const disposers = [
    effect(() => {
      const { name, gain, muted, icon: carried } = bus.get();
      $name.textContent = name;
      setIcon(
        $icon.querySelector('.icon'),
        master ? MASTER_ICON : carried ? ICON_OF[carried] : BUS_ICON,
        {
          size: 'xl'
        }
      );
      if (!master) {
        $icon.setAttribute('aria-label', LABEL.BUS_ICON_HINT(name));
        $icon.dataset.tooltip = LABEL.BUS_ICON_HINT(name);
      }
      el.setAttribute('aria-label', name);
      $fader.setAttribute('aria-label', LABEL.BUS_FADER(name));
      $mute.setAttribute('aria-label', LABEL.BUS_MUTE_HINT(name));
      $mute.dataset.tooltip = LABEL.BUS_MUTE_HINT(name);
      $solo.setAttribute('aria-label', LABEL.BUS_SOLO_HINT(name));
      $solo.dataset.tooltip = LABEL.BUS_SOLO_HINT(name);
      $menu?.setAttribute('aria-label', LABEL.BUS_MENU(name));
      $mute.setAttribute('aria-pressed', String(muted));
      $mute.classList.toggle('active', muted);
      // Not while in the hand: the bus follows the fader, not the other way round
      if (!fader.el.classList.contains('is-dragging')) showGain(gain);
    }),
    effect(() => {
      const on = soloed.get();
      $solo.setAttribute('aria-pressed', String(on));
      $solo.classList.toggle('active', on);
    }),
    effect(() => {
      el.classList.toggle('is-silenced', silenced.get() || bus.get().muted);
    }),
    effect(() => fader.level(level.get()))
  ];

  return {
    el,
    destroy() {
      disposers.forEach(dispose => dispose());
      $fader.removeEventListener('input', onInput);
      $fader.removeEventListener('change', onChange);
      $mute.removeEventListener('click', options.onMute);
      $solo.removeEventListener('click', options.onSolo);
      $name.removeEventListener('dblclick', rename);
      fader.destroy();
      menu?.destroy();
      iconMenu?.destroy();
      el.remove();
    }
  };
}
