// @ts-check

/**
 * Bus commands (ADR 028): add, remove and route buses, set their fader, pan and mute, their
 * effects and their sends. Master is always there and last; its limiter stays last on it; no
 * route loops. Limits are refused, never cut short.
 * @typedef {import('../model').Project} Project
 * @typedef {import('../buses').Bus} Bus
 * @typedef {import('../buses').BusInsert} BusInsert
 * @typedef {import('./helpers').Command} Command
 * @typedef {import('./helpers').CommandDef} CommandDef
 */
import { isFiniteNumber, LIMITS, newId } from '../model';
import {
  BUS_ICONS,
  BUS_KINDS,
  MASTER,
  busOf,
  busesOf,
  cleanInsert,
  createBus,
  createInsert,
  INSERT_TYPES,
  invalidInsert,
  invalidSends,
  loopError
} from '../buses';
import { COMPRESSOR_FIELDS, DEESSER_FIELDS, GATE_FIELDS, LIMITER_FIELDS } from '../dynamics';
import { putClip } from './helpers';
import { EQ, slotSchema } from './effects';
import { boolean, list, number, object, oneOf, string } from './schema';

const BUS_ID = string('id of the bus');
const NAME = string('its name in the Mixer');
const GAIN = number('linear: 0 (silent), 1 (as it comes), up to 3.981 (+12 dB)', {
  minimum: 0,
  maximum: LIMITS.MAX_GAIN
});
const PAN = number('-1 (left) to 1 (right); a balance on stereo', { minimum: -1, maximum: 1 });
const SEND_GAIN = number('dB', { minimum: LIMITS.MIN_SEND_GAIN, maximum: LIMITS.MAX_SEND_GAIN });
const INDEX = number('position in the Mixer, 0 = first', { minimum: 0 });
const KIND = oneOf('a bus clips go to, or a return fed by sends', BUS_KINDS);
const ICON = oneOf('what it carries, its icon in the Mixer', BUS_ICONS);
const SEND = object(
  {
    to: string('the bus it goes to'),
    gain: SEND_GAIN,
    pre: boolean('before the fader (true) or after it')
  },
  ['to', 'gain']
);

/** Each effect's values, as a bus holds them beside its id and type */
const INSERT_VALUES = {
  eq: EQ.anyOf[0],
  gate: slotSchema('gate', GATE_FIELDS).anyOf[0],
  compressor: slotSchema('compressor', COMPRESSOR_FIELDS).anyOf[0],
  deesser: slotSchema('de-esser', DEESSER_FIELDS).anyOf[0],
  limiter: slotSchema('limiter', LIMITER_FIELDS).anyOf[0]
};
const INSERT = {
  anyOf: /** @type {Array<keyof typeof INSERT_VALUES>} */ ([
    'eq',
    'gate',
    'compressor',
    'deesser'
  ]).map(type => {
    const values = INSERT_VALUES[type];
    return object(
      {
        id: string('optional: id of the effect'),
        type: oneOf('the effect', [type]),
        ...values.properties
      },
      ['type', ...values.required]
    );
  }),
  description: 'an effect: EQ (its bands), gate, compressor or de-esser, with its values'
};

/** @param {unknown} gain */
const invalidGain = gain =>
  isFiniteNumber(gain) && gain >= 0 && gain <= LIMITS.MAX_GAIN
    ? null
    : 'gain must be 0 to 3.981 (+12 dB)';

/**
 * Master's fader comes after its limiter: it only turns down, so the ceiling holds whatever it
 * does; the limiter's own gain turns up
 * @param {unknown} gain
 */
const invalidMasterGain = gain =>
  isFiniteNumber(gain) && gain >= 0 && gain <= 1
    ? null
    : "Master's gain must be 0 to 1: it comes after the limiter, whose gain turns it up";

/** @param {unknown} pan */
const invalidPan = pan =>
  isFiniteNumber(pan) && pan >= -1 && pan <= 1 ? null : 'pan must be -1 (left) to 1 (right)';

/** @param {unknown} name */
const invalidName = name =>
  typeof name === 'string' && name.trim() ? null : 'name must be some text';

/**
 * Why a bus cannot be in the project as it would be with it, or null (its loops included)
 * @param {Project} project - with the bus in place
 * @param {Bus} bus
 */
function invalidBus(project, bus) {
  if (!bus || typeof bus.id !== 'string' || !bus.id) return 'A bus needs an id';
  const master = bus.id === MASTER;
  if (master ? bus.kind !== 'master' : !BUS_KINDS.includes(bus.kind))
    return `kind must be ${BUS_KINDS.join(' or ')}`;
  const output = master
    ? bus.output === null
      ? null
      : "Master's output is the speakers: null"
    : bus.output === bus.id
      ? 'A bus cannot go to itself'
      : busOf(project, bus.output)
        ? null
        : `No bus with id "${bus.output}" to go to`;
  return (
    invalidName(bus.name) ??
    (master ? invalidMasterGain(bus.gain) : invalidGain(bus.gain)) ??
    invalidPan(bus.pan) ??
    (typeof bus.muted === 'boolean' ? null : 'muted must be true or false') ??
    (bus.icon === undefined || BUS_ICONS.includes(bus.icon)
      ? null
      : `icon must be ${BUS_ICONS.join(', ')}`) ??
    output ??
    invalidInserts(bus) ??
    invalidSends(project, bus.sends, bus.id) ??
    loopError(busesOf(project), bus.id)
  );
}

/**
 * Why a bus's effects cannot be, or null: valid each, one id each, at most MAX_INSERTS; a limiter
 * on Master only, once, last
 * @param {Bus} bus
 */
function invalidInserts({ id, inserts }) {
  if (!Array.isArray(inserts)) return 'inserts must be a list';
  if (inserts.length > LIMITS.MAX_INSERTS) return `at most ${LIMITS.MAX_INSERTS} effects on a bus`;
  const ids = new Set(inserts.map(insert => insert?.id));
  if (ids.size !== inserts.length) return 'each effect needs an id of its own';
  for (const insert of inserts) {
    const error = invalidInsert(insert);
    if (error) return error;
  }
  const limiters = inserts.filter(insert => insert.type === 'limiter');
  if (id !== MASTER) return limiters.length ? 'Only Master has a limiter' : null;
  return limiters.length === 1 && inserts.at(-1)?.type === 'limiter'
    ? null
    : 'Master has one limiter, its last effect';
}

/** The project with its buses as given */
const withBuses = (/** @type {Project} */ project, /** @type {Bus[]} */ buses) => ({
  ...project,
  buses
});

/** The project with a bus put in place of the one with its id, or at `index` */
const putBus = (/** @type {Project} */ project, /** @type {Bus} */ bus, index = -1) => {
  const buses = busesOf(project).filter(each => each.id !== bus.id);
  const at = index >= 0 ? index : busesOf(project).findIndex(each => each.id === bus.id);
  buses.splice(at < 0 ? buses.length - 1 : at, 0, bus);
  return withBuses(project, buses);
};

/** @param {Project} project @param {string} busId */
const busIndex = (project, busId) => busesOf(project).findIndex(bus => bus.id === busId);

/** @param {Project} project @param {Command} command */
const missingBus = (project, command) =>
  busOf(project, command.busId) ? null : `No bus with id "${command.busId}"`;

/** @param {Project} project @param {Command} command */
const notMaster = (project, command) =>
  missingBus(project, command) ??
  (command.busId === MASTER ? 'Master is always there and last' : null);

/**
 * Where a new bus goes in the Mixer: a bus before the returns, a return before Master
 * @param {Project} project
 * @param {Bus['kind']} kind
 */
export const defaultBusIndex = (project, kind) => {
  const buses = busesOf(project);
  const firstReturn = buses.findIndex(bus => bus.kind === 'return');
  return kind === 'bus' && firstReturn >= 0 ? firstReturn : buses.length - 1;
};

/**
 * A command that changes a bus; undone by putting the bus back as it was
 * @param {string} description
 * @param {Record<string, import('./schema').JsonSchema>} properties - besides the bus's id
 * @param {(command: Command, bus: Bus, project: Project) => string | null} invalid
 * @param {(bus: Bus, command: Command) => Bus} change
 * @returns {CommandDef}
 */
const busSetter = (
  description,
  properties,
  invalid,
  change,
  required = Object.keys(properties)
) => ({
  description,
  schema: object({ busId: BUS_ID, ...properties }, ['busId', ...required]),
  validate: (project, command) => {
    const bus = busOf(project, command.busId);
    if (!bus) return `No bus with id "${command.busId}"`;
    const error = invalid(command, bus, project);
    if (error) return error;
    const next = change(bus, command);
    return invalidBus(putBus(project, next), next);
  },
  apply: (project, command) => {
    const bus = /** @type {Bus} */ (busOf(project, command.busId));
    return {
      project: putBus(project, change(bus, command)),
      inverse: [{ type: 'bus.restore', bus }]
    };
  }
});

/**
 * A command that fills in what it was not given, so that a redo makes the same objects
 * @param {CommandDef} def
 * @param {NonNullable<CommandDef['prepare']>} prepare
 * @returns {CommandDef}
 */
const withPrepare = (def, prepare) => ({ ...def, prepare });

/** @param {Bus} bus @param {string} insertId */
const insertOf = (bus, insertId) => bus.inserts.find(insert => insert.id === insertId);

/** @type {Record<string, CommandDef>} */
export const busCommands = {
  'bus.add': {
    description:
      'Add a bus: a bus clips go to, or a return fed by sends. It goes to Master unless told otherwise',
    schema: object(
      {
        bus: object(
          {
            id: string('optional: id of the bus'),
            name: NAME,
            kind: KIND,
            gain: GAIN,
            pan: PAN,
            muted: boolean('optional: plays nothing'),
            output: string('optional: the bus it goes to (default Master)'),
            inserts: list('optional: its effects, in order', INSERT),
            sends: list(`optional: its sends, at most ${LIMITS.MAX_SENDS}`, SEND),
            icon: { ...ICON, description: `optional: ${ICON.description}` }
          },
          ['name', 'kind']
        ),
        index: {
          ...INDEX,
          description: 'optional: its place in the Mixer (default: with its kind)'
        }
      },
      ['bus']
    ),
    prepare: (project, command) => {
      const bus = createBus({ ...command.bus, id: command.bus?.id ?? newId() });
      return {
        ...command,
        bus: {
          ...bus,
          inserts: Array.isArray(bus.inserts)
            ? bus.inserts.map(insert => ({ ...insert, id: insert?.id ?? newId() }))
            : bus.inserts,
          sends: Array.isArray(bus.sends)
            ? bus.sends.map(send => ({ pre: false, ...send }))
            : bus.sends
        },
        index: command.index ?? defaultBusIndex(project, bus.kind)
      };
    },
    validate: (project, { bus, index }) => {
      const buses = busesOf(project);
      if (busOf(project, bus.id)) return `A bus with id "${bus.id}" exists`;
      if (buses.length >= LIMITS.MAX_BUSES)
        return `At most ${LIMITS.MAX_BUSES} buses, Master included`;
      if (!Number.isInteger(index) || index < 0 || index > buses.length - 1)
        return `index must be 0 to ${buses.length - 1}: Master stays last`;
      return invalidBus(putBus(project, bus, index), bus);
    },
    apply: (project, { bus, index }) => ({
      project: putBus(project, { ...bus, inserts: bus.inserts.map(cleanInsert) }, index),
      inverse: [{ type: 'bus.remove', busId: bus.id }]
    })
  },

  'bus.remove': {
    description:
      'Remove a bus: what went to it goes where it went, and sends to it go. Master stays',
    schema: object({ busId: BUS_ID }),
    validate: notMaster,
    apply: (project, { busId }) => {
      const gone = /** @type {Bus} */ (busOf(project, busId));
      const index = busIndex(project, busId);
      /** @type {Command[]} */
      const inverse = [{ type: 'bus.restore', bus: gone, index }];
      let next = withBuses(
        project,
        busesOf(project)
          .filter(bus => bus.id !== busId)
          .map(bus => {
            if (bus.output !== busId && !bus.sends.some(send => send.to === busId)) return bus;
            inverse.push({ type: 'bus.restore', bus });
            return {
              ...bus,
              output: bus.output === busId ? gone.output : bus.output,
              sends: bus.sends.filter(send => send.to !== busId)
            };
          })
      );
      for (const clip of Object.values(project.clips)) {
        const sends = clip.sends ?? [];
        if (clip.output !== busId && !sends.some(send => send.to === busId)) continue;
        inverse.push({ type: 'clip.restore', clip });
        next = putClip(next, {
          ...clip,
          output: clip.output === busId ? /** @type {string} */ (gone.output) : clip.output,
          sends: sends.filter(send => send.to !== busId)
        });
      }
      return { project: next, inverse };
    }
  },

  'bus.restore': {
    description: 'Put a bus back as it was, where it was',
    schema: object({ bus: { type: 'object', description: 'the bus as it was' }, index: INDEX }, [
      'bus'
    ]),
    internal: true,
    validate: (project, { bus, index }) => invalidBus(putBus(project, bus, index ?? -1), bus),
    apply: (project, { bus, index }) => {
      const was = busOf(project, bus.id);
      return {
        project: putBus(project, bus, index ?? -1),
        inverse: [
          was
            ? { type: 'bus.restore', bus: was, index: busIndex(project, bus.id) }
            : { type: 'bus.remove', busId: bus.id }
        ]
      };
    }
  },

  'bus.rename': busSetter(
    'Rename a bus',
    { name: NAME },
    ({ name }) => invalidName(name),
    (bus, { name }) => ({ ...bus, name: name.trim() })
  ),

  'bus.setIcon': busSetter(
    "Show what a bus carries: its icon in the Mixer; without an icon, a bus's own",
    { icon: { ...ICON, description: `optional: ${ICON.description} (none: a bus's own)` } },
    () => null,
    ({ icon: _icon, ...bus }, { icon }) => (icon ? { ...bus, icon } : bus),
    []
  ),

  'bus.move': {
    description: 'Move a bus in the Mixer; Master stays last',
    schema: object({ busId: BUS_ID, index: INDEX }),
    validate: (project, command) => {
      const last = busesOf(project).length - 2;
      return (
        notMaster(project, command) ??
        (Number.isInteger(command.index) && command.index >= 0 && command.index <= last
          ? null
          : `index must be 0 to ${last}: Master stays last`)
      );
    },
    apply: (project, { busId, index }) => {
      const from = busIndex(project, busId);
      const buses = [...busesOf(project)];
      const [bus] = buses.splice(from, 1);
      buses.splice(index, 0, bus);
      return {
        project: withBuses(project, buses),
        inverse: [{ type: 'bus.move', busId, index: from }]
      };
    }
  },

  'bus.setGain': busSetter(
    "Set a bus's fader; Master's only turns down (0 to 1): it comes after its limiter",
    { gain: GAIN },
    ({ gain }, bus) => (bus.id === MASTER ? invalidMasterGain(gain) : invalidGain(gain)),
    (bus, { gain }) => ({ ...bus, gain })
  ),

  'bus.setPan': busSetter(
    'Place a bus between the left and right speakers (a balance on stereo)',
    { pan: PAN },
    ({ pan }) => invalidPan(pan),
    (bus, { pan }) => ({ ...bus, pan })
  ),

  'bus.setMuted': busSetter(
    'Mute or unmute a bus; its pre-fader sends go on',
    { muted: boolean('true to play nothing after its fader') },
    ({ muted }) => (typeof muted === 'boolean' ? null : 'muted must be true or false'),
    (bus, { muted }) => ({ ...bus, muted })
  ),

  'bus.setOutput': busSetter(
    'Send a bus to another bus; never back to itself through the others',
    { output: string('the bus it goes to') },
    ({ output, busId }) =>
      busId === MASTER
        ? "Master's output is the speakers"
        : typeof output === 'string'
          ? null
          : 'output must be the id of a bus',
    (bus, { output }) => ({ ...bus, output })
  ),

  'bus.addInsert': withPrepare(
    busSetter(
      `Add an effect to a bus: EQ, gate, compressor or de-esser, at most ${LIMITS.MAX_INSERTS}; on Master, before its limiter`,
      {
        insert: INSERT,
        index: { ...INDEX, description: 'optional: its place among the effects (default: last)' }
      },
      ({ insert, index }, bus) => {
        if (insert?.type === 'limiter') return 'Only Master has a limiter, and it has one';
        if (bus.inserts.length >= LIMITS.MAX_INSERTS)
          return `at most ${LIMITS.MAX_INSERTS} effects on a bus`;
        if (bus.inserts.some(each => each.id === insert?.id))
          return `An effect with id "${insert.id}" is on the bus`;
        const last = bus.inserts.length - (bus.id === MASTER ? 1 : 0);
        return index === undefined || (Number.isInteger(index) && index >= 0 && index <= last)
          ? null
          : `index must be 0 to ${last}`;
      },
      (bus, { insert, index }) => {
        const inserts = [...bus.inserts];
        const at = index ?? bus.inserts.length - (bus.id === MASTER ? 1 : 0);
        inserts.splice(at, 0, invalidInsert(insert) ? insert : cleanInsert(insert));
        return { ...bus, inserts };
      },
      ['insert']
    ),
    (_project, command) => {
      // A type alone takes that effect's defaults
      const { insert } = command;
      const id = insert?.id ?? newId();
      const defaults = INSERT_TYPES.includes(insert?.type) ? createInsert(insert.type, id) : {};
      return { ...command, insert: { ...defaults, ...insert, id } };
    }
  ),

  'bus.setInsert': busSetter(
    "Set some of an effect's values on a bus: its switch, its fields, an EQ's bands",
    {
      insertId: string('id of the effect'),
      values: {
        type: 'object',
        description: "the values to change: on, or the effect's fields (bands for an EQ)"
      }
    },
    ({ insertId, values }, bus) =>
      !insertOf(bus, insertId)
        ? `No effect with id "${insertId}" on the bus`
        : !values || typeof values !== 'object' || 'id' in values || 'type' in values
          ? "values must be an object of the effect's values, without its id or type"
          : null,
    (bus, { insertId, values }) => ({
      ...bus,
      inserts: bus.inserts.map(insert => {
        if (insert.id !== insertId) return insert;
        const next = { ...insert, ...values };
        return invalidInsert(next) ? next : cleanInsert(next);
      })
    })
  ),

  'bus.moveInsert': busSetter(
    "Move an effect among a bus's effects; Master's limiter stays last",
    { insertId: string('id of the effect'), index: { ...INDEX, description: 'its new place' } },
    ({ insertId, index }, bus) => {
      const insert = insertOf(bus, insertId);
      if (!insert) return `No effect with id "${insertId}" on the bus`;
      if (insert.type === 'limiter') return "Master's limiter stays last";
      const last = bus.inserts.length - (bus.id === MASTER ? 2 : 1);
      return Number.isInteger(index) && index >= 0 && index <= last
        ? null
        : `index must be 0 to ${last}`;
    },
    (bus, { insertId, index }) => {
      const inserts = bus.inserts.filter(insert => insert.id !== insertId);
      inserts.splice(index, 0, /** @type {BusInsert} */ (insertOf(bus, insertId)));
      return { ...bus, inserts };
    }
  ),

  'bus.removeInsert': busSetter(
    "Remove an effect from a bus; Master's limiter stays",
    { insertId: string('id of the effect') },
    ({ insertId }, bus) => {
      const insert = insertOf(bus, insertId);
      if (!insert) return `No effect with id "${insertId}" on the bus`;
      return insert.type === 'limiter' ? "Master's limiter stays" : null;
    },
    (bus, { insertId }) => ({
      ...bus,
      inserts: bus.inserts.filter(insert => insert.id !== insertId)
    })
  ),

  'bus.setSend': busSetter(
    'Send part of a bus to another bus, before or after its fader, or stop it with gain: null',
    {
      to: string('the bus it goes to'),
      gain: { anyOf: [SEND_GAIN, { type: 'null' }], description: 'dB, or null to remove it' },
      pre: boolean('optional: before the fader (default: as it was, else after)')
    },
    ({ to, gain, pre }, bus) =>
      gain === null
        ? bus.sends.some(send => send.to === to)
          ? null
          : `The bus sends nothing to "${to}"`
        : pre !== undefined && typeof pre !== 'boolean'
          ? 'pre must be true or false'
          : null,
    (bus, { to, gain, pre }) => {
      const was = bus.sends.find(send => send.to === to);
      if (gain === null) return { ...bus, sends: bus.sends.filter(send => send !== was) };
      const send = { to, gain, pre: pre ?? was?.pre ?? false };
      return {
        ...bus,
        sends: was ? bus.sends.map(each => (each === was ? send : each)) : [...bus.sends, send]
      };
    },
    ['to', 'gain']
  )
};
