// @ts-check

import { LABEL } from '../config/constants';
import { MASTER } from './buses';

/**
 * A mix's stems (ADR 022): what each bus puts into Master, rendered apart. A stem for each bus
 * that goes straight to Master (by its output or a send) and is heard there, and Direct for the
 * clips that do. A stem is its bus's signal as Master gets it, with everything that feeds it:
 * together they are Master's input.
 *
 * @typedef {import('./mix').Mix} Mix
 * @typedef {import('./mix').BusMix} BusMix
 * @typedef {import('./mix').ClipMix} ClipMix
 *
 * A bus's stem, or Direct's (bus null): the clips that go straight to Master
 * @typedef {{ bus: string | null, name: string }} Stem
 */

/**
 * Whether a bus puts something into Master: its output unless muted, a send unless muted after
 * the fader; a bus a solo leaves out, or nothing plays into, puts nothing
 * @param {BusMix} bus
 */
const reachesMaster = ({ output, sends, muted, fed, heard }) =>
  fed &&
  heard &&
  ((output === MASTER && !muted) || sends.some(send => send.to === MASTER && (!muted || send.pre)));

/** @param {ClipMix} clip */
const straightToMaster = ({ output, sends, muted }) =>
  !muted && (output === MASTER || sends.some(send => send.to === MASTER));

/**
 * The stems a mix sounds in: its buses' in the Mixer's order, then Direct. A bus muted, left out
 * by a solo or fed by nothing has none.
 * @param {Mix} mix
 * @returns {Stem[]}
 */
export function stemsOf(mix) {
  /** @type {Stem[]} */
  const stems = Object.entries(mix.buses)
    .filter(([id, bus]) => id !== MASTER && reachesMaster(bus))
    .map(([id, bus]) => ({ bus: id, name: bus.name }));
  if (Object.values(mix.clips).some(straightToMaster))
    stems.push({ bus: null, name: LABEL.DIRECT_STEM });
  return stems;
}

/**
 * The mix that plays one stem alone into Master. What feeds the stem's bus plays as in the mix;
 * every route into Master that is not the stem's goes to a bus that is never heard, and clips
 * that cannot reach the stem are left out. Master plays its chain (effects, limiter, fader and
 * balance) on the stem alone with `masterChain`; without, it passes the stem as it gets it.
 * @param {Mix} mix
 * @param {Stem} stem
 * @param {{ masterChain?: boolean }} [options]
 * @returns {Mix}
 */
export function stemMix(mix, { bus: own }, { masterChain = false } = {}) {
  let sink = 'stem-sink';
  while (sink in mix.buses) sink += '_';

  /** @type {Map<string, Set<string>>} the buses each bus reaches, itself included */
  const reached = new Map();
  /** @param {string} id @returns {Set<string>} */
  const reach = id => {
    const known = reached.get(id);
    if (known) return known;
    const set = new Set([id]);
    reached.set(id, set);
    const bus = mix.buses[id];
    if (bus) {
      [...(bus.output === null ? [] : [bus.output]), ...bus.sends.map(send => send.to)].forEach(
        next => reach(next).forEach(each => set.add(each))
      );
    }
    return set;
  };
  /**
   * Whether a route belongs to the stem: into Master from the stem's bus (from the clips, for
   * Direct), or into a bus that leads to the stem's
   * @param {string | null} from - a bus, null for a clip
   * @param {string} to
   */
  const belongs = (from, to) => (to === MASTER ? from === own : own !== null && reach(to).has(own));

  /** @type {Record<string, ClipMix>} */
  const clips = {};
  for (const [id, clip] of Object.entries(mix.clips)) {
    const output = belongs(null, clip.output);
    const sends = clip.sends.filter(send => belongs(null, send.to));
    if (output || sends.length) clips[id] = { ...clip, output: output ? clip.output : sink, sends };
  }

  /** @type {Record<string, BusMix>} */
  const buses = {};
  for (const [id, bus] of Object.entries(mix.buses)) {
    if (id === MASTER) {
      buses[id] = masterChain ? bus : { ...bus, gain: 1, pan: 0, muted: false, inserts: [] };
      continue;
    }
    buses[id] = {
      ...bus,
      output: bus.output === null || belongs(id, bus.output) ? bus.output : sink,
      sends: bus.sends.filter(send => belongs(id, send.to))
    };
  }
  buses[sink] = {
    name: sink,
    kind: 'bus',
    gain: 0,
    pan: 0,
    muted: true,
    inserts: [],
    sends: [],
    output: MASTER,
    fed: false,
    heard: false
  };

  return {
    ...mix,
    clips,
    buses,
    busOrder: [...mix.busOrder.filter(id => id !== MASTER), sink, MASTER]
  };
}
