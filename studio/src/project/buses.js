// @ts-check

/**
 * Buses (ADR 028): where clips and other buses go. Each has a gain, a pan, a mute, its effects
 * in a free list and its sends; Master is always there, last in the Mixer, and ends every route.
 * No route loops: a bus's output and its sends, followed on, never come back to it.
 */
import { LABEL } from '../config/constants';
import { LIMITS, isFiniteNumber } from './model';
import { cleanEq, createEq, invalidEq } from './eq';
import {
  COMPRESSOR_FIELDS,
  DEESSER_FIELDS,
  GATE_FIELDS,
  LIMITER_FIELDS,
  cleanSlot,
  invalidSlot,
  values
} from './dynamics';

/** @typedef {import('./model').Project} Project */
/** @typedef {import('./model').Clip} Clip */

/** @typedef {'master' | 'bus' | 'return'} BusKind */
/** @typedef {'voice' | 'drums' | 'bass' | 'guitar' | 'keys' | 'other' | 'fx'} BusIcon */
/** @typedef {'eq' | 'gate' | 'compressor' | 'deesser' | 'limiter'} InsertType */

/**
 * An effect on a bus, its values beside its id and type: an EQ's `on` and `bands` (ADR 014), a
 * dynamics slot's fields (ADR 017, the compressor without `place`), the limiter's
 * @typedef {{ id: string, type: InsertType, on: boolean } & Record<string, any>} BusInsert
 */

/**
 * Part of a bus's signal sent to another bus, at `gain` dB: before its fader (`pre`) or after it
 * @typedef {{ to: string, gain: number, pre: boolean }} BusSend
 */

/**
 * @typedef {Object} Bus
 * @property {string} id
 * @property {string} name
 * @property {BusKind} kind - Master; a bus clips go to; a return, fed by sends
 * @property {number} gain - linear: 0 to LIMITS.MAX_GAIN
 * @property {number} pan - -1 to 1; a balance on stereo
 * @property {boolean} muted
 * @property {string | null} output - a bus; null for Master: the speakers
 * @property {BusInsert[]} inserts - in signal order; Master's limiter is always last
 * @property {BusSend[]} sends
 * @property {BusIcon} [icon] - what it carries, its icon in the Mixer; none: a bus's own icon
 */

export const MASTER = 'master';

/** What a bus can show it carries */
/** @type {BusIcon[]} */
export const BUS_ICONS = ['voice', 'drums', 'bass', 'guitar', 'keys', 'other', 'fx'];

/** The icon of a separation's stem's bus, by stem */
/** @type {Record<string, BusIcon>} */
export const STEM_ICONS = { vocals: 'voice', drums: 'drums', bass: 'bass', other: 'other' };

/** @type {BusKind[]} */
export const BUS_KINDS = ['bus', 'return'];

/** The effects a bus can hold; the limiter on Master only, once, last */
/** @type {InsertType[]} */
export const INSERT_TYPES = ['eq', 'gate', 'compressor', 'deesser', 'limiter'];

/** Each dynamics effect's fields (a compressor's place is a clip's only) */
const FIELDS = {
  gate: GATE_FIELDS,
  compressor: COMPRESSOR_FIELDS,
  deesser: DEESSER_FIELDS,
  limiter: LIMITER_FIELDS
};

/**
 * A new effect of a type, on: an EQ's flat bands, a dynamics effect's defaults
 * @param {InsertType} type
 * @param {string} id
 * @returns {BusInsert}
 */
export const createInsert = (type, id) =>
  type === 'eq' ? { id, type, ...createEq() } : { id, type, on: true, ...values(FIELDS[type]) };

/**
 * A new Master: an EQ (flat), a compressor and the limiter (ceiling −1 dBTP), all off, so a
 * project nobody touched plays as it did without them
 * @returns {Bus}
 */
export const createMaster = () => ({
  id: MASTER,
  name: LABEL.MASTER_BUS,
  kind: 'master',
  gain: 1,
  pan: 0,
  muted: false,
  output: null,
  inserts: /** @type {InsertType[]} */ (['eq', 'compressor', 'limiter']).map(type => ({
    ...createInsert(type, `master-${type}`),
    on: false
  })),
  sends: []
});

/**
 * A bus with every field set; Master's output unless another is given
 * @param {Partial<Bus> & Pick<Bus, 'id' | 'name'>} fields
 * @returns {Bus}
 */
export const createBus = fields => ({
  kind: 'bus',
  gain: 1,
  pan: 0,
  muted: false,
  output: MASTER,
  inserts: [],
  sends: [],
  ...fields
});

/**
 * Why an effect cannot be on a bus, or null
 * @param {any} insert
 * @returns {string | null}
 */
export function invalidInsert(insert) {
  if (!insert || typeof insert !== 'object') return 'an effect must be an object';
  if (typeof insert.id !== 'string' || !insert.id) return 'an effect needs an id';
  const { id: _id, type, ...rest } = insert;
  if (!INSERT_TYPES.includes(type)) return `an effect's type must be ${INSERT_TYPES.join(', ')}`;
  return type === 'eq' ? invalidEq(rest) : invalidSlot(type, rest, FIELDS[type]);
}

/**
 * Only an effect's own fields, so nothing else is saved with it
 * @param {BusInsert} insert
 * @returns {BusInsert}
 */
export const cleanInsert = ({ id, type, ...rest }) => ({
  id,
  type,
  ...(type === 'eq' ? cleanEq(/** @type {any} */ (rest)) : cleanSlot(rest, FIELDS[type]))
});

/** @param {unknown} gain */
export const invalidSendGain = gain =>
  isFiniteNumber(gain) && gain >= LIMITS.MIN_SEND_GAIN && gain <= LIMITS.MAX_SEND_GAIN
    ? null
    : `a send's gain must be ${LIMITS.MIN_SEND_GAIN} to ${LIMITS.MAX_SEND_GAIN} dB`;

/**
 * Why a list of sends cannot be someone's, or null
 * @param {Project} project
 * @param {unknown} sends
 * @param {string | null} from - the bus that sends; null for a clip
 */
export function invalidSends(project, sends, from) {
  if (!Array.isArray(sends)) return 'sends must be a list';
  if (sends.length > LIMITS.MAX_SENDS) return `at most ${LIMITS.MAX_SENDS} sends`;
  /** @type {Set<string>} */
  const seen = new Set();
  for (const send of sends) {
    const allowed = from === null ? ['to', 'gain'] : ['to', 'gain', 'pre'];
    if (!send || typeof send !== 'object' || Object.keys(send).some(key => !allowed.includes(key)))
      return `a send is { ${allowed.join(', ')} }`;
    if (!busOf(project, send.to)) return `No bus with id "${send.to}" to send to`;
    if (send.to === from) return 'A bus cannot send to itself';
    if (seen.has(send.to)) return `One send to "${send.to}" only`;
    seen.add(send.to);
    const error =
      invalidSendGain(send.gain) ??
      (from !== null && typeof send.pre !== 'boolean' ? 'pre must be true or false' : null);
    if (error) return error;
  }
  return null;
}

/** The project's buses: Master alone for a project made before buses */
export const busesOf = (/** @type {Partial<Project>} */ project) =>
  project.buses ?? [createMaster()];

/** @param {Partial<Project>} project @param {string} id */
export const busOf = (project, id) => busesOf(project).find(bus => bus.id === id);

/** Where a bus's signal goes: its output, then its sends' buses */
const targetsOf = (/** @type {Bus} */ bus) => [
  ...(bus.output === null ? [] : [bus.output]),
  ...bus.sends.map(send => send.to)
];

/**
 * A route that comes back where it started, by bus id ([a, b, a]), or null when there is none
 * @param {Bus[]} buses
 * @param {string} [first] - the bus to follow first: a loop through it starts there
 * @returns {string[] | null}
 */
export function findLoop(buses, first) {
  const byId = new Map(buses.map(bus => [bus.id, bus]));
  /** @type {Map<string, 'open' | 'done'>} */
  const state = new Map();
  /** @type {string[]} */
  const path = [];
  /** @param {string} id @returns {string[] | null} */
  const visit = id => {
    if (state.get(id) === 'done') return null;
    if (state.get(id) === 'open') return [...path.slice(path.indexOf(id)), id];
    const bus = byId.get(id);
    if (!bus) return null;
    state.set(id, 'open');
    path.push(id);
    for (const next of targetsOf(bus)) {
      const loop = visit(next);
      if (loop) return loop;
    }
    path.pop();
    state.set(id, 'done');
    return null;
  };
  for (const id of [...(first ? [first] : []), ...buses.map(bus => bus.id)]) {
    const loop = visit(id);
    if (loop) return loop;
  }
  return null;
}

/**
 * Why buses cannot route this way: a loop, named bus by bus from `first`; null when none
 * @param {Bus[]} buses
 * @param {string} [first]
 */
export function loopError(buses, first) {
  const loop = findLoop(buses, first);
  if (!loop) return null;
  const names = loop.map(id => buses.find(bus => bus.id === id)?.name || id);
  return `That would send the signal round in a loop: ${names.join(' → ')}`;
}

/**
 * The order buses are mixed in: each after every bus that goes into it (by its output or a
 * send), ties by id; Master last. The buses must not loop.
 * @param {Bus[]} buses
 * @returns {string[]}
 */
export function processingOrder(buses) {
  const ids = new Set(buses.map(bus => bus.id));
  /** @type {Map<string, Set<string>>} each bus's targets, once each */
  const targets = new Map(
    buses.map(bus => [bus.id, new Set(targetsOf(bus).filter(id => ids.has(id)))])
  );
  /** @type {Map<string, number>} how many buses go into each */
  const feeders = new Map(buses.map(bus => [bus.id, 0]));
  targets.forEach(set => set.forEach(id => feeders.set(id, (feeders.get(id) ?? 0) + 1)));
  const ready = buses.filter(bus => feeders.get(bus.id) === 0).map(bus => bus.id);
  /** @type {string[]} */
  const order = [];
  while (ready.length) {
    ready.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const id = /** @type {string} */ (ready.shift());
    order.push(id);
    targets.get(id)?.forEach(next => {
      const left = /** @type {number} */ (feeders.get(next)) - 1;
      feeders.set(next, left);
      if (left === 0) ready.push(next);
    });
  }
  return order;
}

/** Where a clip's signal goes: its output, then its sends' buses */
const clipTargets = (/** @type {Clip} */ clip) => [
  clip.output ?? MASTER,
  ...(clip.sends ?? []).map(send => send.to)
];

/**
 * What is heard while some buses are soloed (ADR 018): those buses, what feeds them (clips and
 * buses, through outputs and sends) and what they feed, and return buses, solo-safe, with what
 * they feed; everything else is muted. Null when no bus is soloed.
 * @param {Partial<Project>} project
 * @param {string[]} [solo] - bus ids
 * @returns {{ buses: Set<string>, clips: Set<string> } | null}
 */
export function soloed(project, solo = []) {
  const buses = busesOf(project);
  const byId = new Map(buses.map(bus => [bus.id, bus]));
  const chosen = new Set(solo.filter(id => byId.has(id)));
  if (chosen.size === 0) return null;

  /** @type {Map<string, Set<string>>} the buses each bus reaches, itself included */
  const reached = new Map();
  /** @param {string} id @returns {Set<string>} */
  const reach = id => {
    const known = reached.get(id);
    if (known) return known;
    const set = new Set([id]);
    reached.set(id, set);
    const bus = byId.get(id);
    if (bus) targetsOf(bus).forEach(next => reach(next).forEach(each => set.add(each)));
    return set;
  };
  const feedsChosen = (/** @type {string[]} */ ids) =>
    ids.some(id => [...reach(id)].some(each => chosen.has(each)));

  /** @type {Set<string>} */
  const heard = new Set();
  for (const bus of buses) {
    if (chosen.has(bus.id) || bus.kind === 'return') reach(bus.id).forEach(id => heard.add(id));
    else if (feedsChosen([bus.id])) heard.add(bus.id);
  }
  const clips = new Set(
    Object.values(project.clips ?? {})
      .filter(clip => feedsChosen(clipTargets(clip)))
      .map(clip => clip.id)
  );
  return { buses: heard, clips };
}
