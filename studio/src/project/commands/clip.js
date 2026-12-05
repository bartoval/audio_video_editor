// @ts-check

/**
 * Clip commands. A clip plays a region of a library audio at a stretch and pitch; its
 * length on the timeline is the region times the stretch.
 * @typedef {import('../model').Project} Project
 * @typedef {import('../model').Clip} Clip
 * @typedef {import('./helpers').Command} Command
 * @typedef {import('./helpers').CommandDef} CommandDef
 */
import { fitFades } from '../fades';
import { cleanEq, invalidEq } from '../eq';
import {
  COMPRESSOR_FIELDS,
  COMPRESSOR_PLACES,
  DEESSER_FIELDS,
  GATE_FIELDS,
  cleanCompressor,
  cleanDeesser,
  cleanGate,
  invalidCompressor,
  invalidDeesser,
  invalidGate
} from '../dynamics';
import { createClip, fitStretch, isFadeCurve, isFiniteNumber, LIMITS, newId } from '../model';
import {
  AUTOMATABLE,
  AUTOMATION_PARAMS,
  MAX_POINTS,
  RANGE_RAMP,
  baseOf,
  cleanLane,
  invalidAutomation,
  invalidLane,
  missingSlot,
  offsetOf,
  timelineToSource,
  withoutLanes,
  writeRange
} from '../automation';
import { LABEL } from '../../config/constants';
import { BUS_ICONS, busOf, busesOf, createBus, invalidSendGain, invalidSends } from '../buses';
import { clipDuration, clipEnd, isRowFree, rowIndex } from '../selectors';
import { defaultBusIndex } from './bus';
import { dropClip, hasRow, missingClip, putClip } from './helpers';
import { EQ, slotSchema } from './effects';
import { boolean, list, number, object, oneOf, string } from './schema';

const CLIP_ID = string('id of the clip');
const SECONDS = description => number(description, { minimum: 0 });
const CURVES = ['linear', 'log', 's'];
const STRETCH = number('output length / region length; 2 = twice as long', {
  minimum: LIMITS.MIN_STRETCH,
  maximum: LIMITS.MAX_STRETCH
});
const PITCH = number('semitones', { minimum: LIMITS.MIN_PITCH, maximum: LIMITS.MAX_PITCH });
const GAIN = number('linear: 0 (silent), 1 (as recorded), up to 3.981 (+12 dB)', {
  minimum: 0,
  maximum: LIMITS.MAX_GAIN
});
const PAN = number('-1 (left) to 1 (right)', { minimum: -1, maximum: 1 });
const PIECE_IDS = list('optional: ids for the two new clips', string('id'));
const OUTPUT = string('the bus it goes to (ADR 028)');
const SEND_GAIN = number('dB', { minimum: LIMITS.MIN_SEND_GAIN, maximum: LIMITS.MAX_SEND_GAIN });
const GATE = slotSchema('gate', GATE_FIELDS);
const COMPRESSOR = slotSchema('compressor', COMPRESSOR_FIELDS, {
  place: oneOf('after the EQ, or before it', COMPRESSOR_PLACES)
});
const DEESSER = slotSchema('de-esser', DEESSER_FIELDS);

const PARAM = oneOf(
  "what to automate: gain, pan, a slot's switch (gate.on) or one of its numbers (gate.threshold)",
  AUTOMATION_PARAMS
);
const LANE = {
  anyOf: [
    {
      ...list(`the lane's points, in order of time, at most ${MAX_POINTS}`, {
        type: 'array',
        items: { type: 'number' },
        minItems: 2,
        maxItems: 2,
        description:
          "[seconds of the library audio, offset from the clip's value: dB for gain, octaves for the de-esser's frequency, the field's own unit otherwise; a switch: 0 off or 1 on]"
      }),
      minItems: 1,
      maxItems: MAX_POINTS
    },
    { type: 'null' }
  ],
  description: 'the lane, or null to remove it'
};
const PARAM_VALUES = description => ({
  type: 'object',
  description,
  propertyNames: { enum: AUTOMATION_PARAMS },
  additionalProperties: { anyOf: [{ type: 'number' }, { type: 'boolean' }] }
});

/**
 * The lanes a range writes: for each parameter, the value wanted inside (`fields`) or the
 * deviation (`offsets`), as a plateau between `range`'s edges on the clip, or why it cannot be
 * @param {Clip} clip
 * @param {Command} command
 * @returns {{ lanes: Record<string, import('../automation').Lane | null> } | { error: string }}
 */
const rangeLanes = (clip, { range, fields = {}, offsets = {} }) => {
  if (
    !range ||
    !isFiniteNumber(range.start) ||
    !isFiniteNumber(range.end) ||
    range.end <= range.start
  )
    return { error: 'range must be { start, end }, timeline seconds, start before end' };
  const start = Math.max(range.start, clip.start);
  const end = Math.min(range.end, clipEnd(clip));
  if (end <= start) return { error: 'The range does not cross the clip' };
  if (!fields || typeof fields !== 'object' || !offsets || typeof offsets !== 'object')
    return { error: 'fields and offsets must be objects' };
  const params = [...new Set([...Object.keys(fields), ...Object.keys(offsets)])];
  if (params.length === 0) return { error: 'Give fields or offsets: what changes in the range' };

  const source = { start: timelineToSource(clip, start), end: timelineToSource(clip, end) };
  const ramp = RANGE_RAMP / clip.stretch;
  /** @type {Record<string, import('../automation').Lane | null>} */
  const lanes = {};
  for (const param of params) {
    const automatable = AUTOMATABLE[param];
    if (!automatable) return { error: `${param} cannot be automated` };
    if (param in fields && param in offsets)
      return { error: `${param}: give a field or an offset, not both` };
    const missing = missingSlot(clip, param);
    if (missing) return { error: missing };
    const base = /** @type {number} */ (baseOf(clip, param));
    const { kind, scale, min, max, unit } = automatable;
    let value;
    if (kind === 'switch') {
      if (param in offsets || typeof fields[param] !== 'boolean')
        return { error: `${param} is a switch: give fields.${param}, true or false` };
      value = fields[param] ? 1 : 0;
    } else if (param in offsets) {
      value = offsets[param];
      if (!isFiniteNumber(value)) return { error: `offsets.${param} must be a number` };
    } else {
      const wanted = fields[param];
      if (!isFiniteNumber(wanted) || wanted < min || wanted > max)
        return { error: `fields.${param} must be ${min} to ${max} ${unit}`.trim() };
      value = offsetOf(base, wanted, scale);
      if (value === null)
        return { error: `${param}: the clip's value is 0, no offset gives another` };
    }
    const lane = writeRange(clip.automation?.[param], source, value, {
      kind,
      neutral: kind === 'switch' ? base : 0,
      ramp
    });
    if (lane && lane.length > MAX_POINTS)
      return { error: `${param}: at most ${MAX_POINTS} points` };
    lanes[param] = lane;
  }
  return { lanes };
};

/**
 * A slot emptied takes its lanes with it
 * @param {Clip} clip
 * @param {'eq' | 'gate' | 'compressor' | 'deesser'} owner
 */
const dropLanesOf = (clip, owner) =>
  withoutLanes(clip.automation ?? {}, param => AUTOMATABLE[param].owner === owner);

const EDGE = 0.001;

/**
 * Why a clip cannot be in the project, or null
 * @param {Project} project
 * @param {Clip} clip
 * @returns {string | null}
 */
const invalidClip = (project, clip) => {
  if (!clip || typeof clip.id !== 'string' || !clip.id) {
    return 'A clip needs an id';
  }

  if (!hasRow(project, clip.rowId)) {
    return `No row with id "${clip.rowId}"`;
  }

  if (typeof clip.audioId !== 'string' || !clip.audioId) {
    return 'A clip needs the library audio it plays (audioId)';
  }

  const { source } = clip;

  if (!source || !isFiniteNumber(source.start) || !isFiniteNumber(source.end)) {
    return 'A clip needs its region of the audio: source.start and source.end, in seconds';
  }

  if (source.start < 0 || source.end <= source.start) {
    return `Region ${source.start}-${source.end} s is empty or before the audio starts`;
  }

  if (!isFiniteNumber(clip.start) || clip.start < 0) {
    return 'start must be 0 or more seconds';
  }

  if (clip.stretch !== fitStretch(clip.stretch)) {
    return `stretch must be ${LIMITS.MIN_STRETCH}-${LIMITS.MAX_STRETCH} in steps of 0.01`;
  }

  return (
    invalidPitch(clip.pitch) ??
    invalidGain(clip.gain) ??
    invalidPan(clip.pan) ??
    (typeof clip.muted === 'boolean' ? null : 'muted must be true or false') ??
    invalidFades(clip) ??
    invalidAutomation(clip) ??
    (busOf(project, clip.output) ? null : `No bus with id "${clip.output}" to go to`) ??
    invalidSends(project, clip.sends, null) ??
    (clip.eq == null ? null : invalidEq(clip.eq)) ??
    (clip.gate == null ? null : invalidGate(clip.gate)) ??
    (clip.compressor == null ? null : invalidCompressor(clip.compressor)) ??
    (clip.deesser == null ? null : invalidDeesser(clip.deesser))
  );
};

/** @param {unknown} pitch */
const invalidPitch = pitch =>
  isFiniteNumber(pitch) && pitch >= LIMITS.MIN_PITCH && pitch <= LIMITS.MAX_PITCH
    ? null
    : `pitch must be ${LIMITS.MIN_PITCH} to ${LIMITS.MAX_PITCH} semitones`;

/** @param {unknown} gain */
const invalidGain = gain =>
  isFiniteNumber(gain) && gain >= 0 && gain <= LIMITS.MAX_GAIN
    ? null
    : 'gain must be 0 to 3.981 (+12 dB)';

/** @param {unknown} pan */
const invalidPan = pan =>
  isFiniteNumber(pan) && pan >= -1 && pan <= 1 ? null : 'pan must be -1 (left) to 1 (right)';

/** @param {Record<string, any>} fades */
const invalidFades = ({ fadeIn, fadeOut, fadeInCurve, fadeOutCurve }) => {
  for (const [name, value] of Object.entries({ fadeIn, fadeOut })) {
    if (value !== undefined && (!isFiniteNumber(value) || value < 0)) {
      return `${name} must be 0 or more seconds`;
    }
  }

  for (const [name, value] of Object.entries({ fadeInCurve, fadeOutCurve })) {
    if (value !== undefined && !isFadeCurve(value)) {
      return `${name} must be linear, log or s`;
    }
  }

  return null;
};

/**
 * The clip with its fades fitted to its length
 * @param {Clip} clip
 * @returns {Clip}
 */
const withFittedFades = clip => ({ ...clip, ...fitFades(clip, clipDuration(clip)) });

/**
 * A part of a clip as a clip of its own: same audio and settings, the region moved by
 * the part's offset divided by the stretch. It keeps the fade of each edge it shares.
 * @param {Clip} clip
 * @param {number} from - seconds from the clip's start
 * @param {number} to
 * @param {string} id
 * @returns {Clip}
 */
const piece = (clip, from, to, id) => {
  const duration = clipDuration(clip);
  const sourceStart = clip.source.start + from / clip.stretch;

  return withFittedFades({
    ...clip,
    id,
    start: clip.start + from,
    source: { start: sourceStart, end: sourceStart + (to - from) / clip.stretch },
    fadeIn: from <= EDGE ? clip.fadeIn : 0,
    fadeOut: to >= duration - EDGE ? clip.fadeOut : 0
  });
};

/**
 * Replace a clip with pieces of it: one command, so one undo step
 * @param {Project} project
 * @param {Clip} clip
 * @param {Clip[]} pieces
 */
const replaceWithPieces = (project, clip, pieces) => {
  let next = dropClip(project, clip.id);
  pieces.forEach(part => (next = putClip(next, part)));

  return {
    project: next,
    inverse: [
      ...pieces.map(part => ({ type: 'clip.remove', clipId: part.id })),
      { type: 'clip.add', clip }
    ]
  };
};

/**
 * A command that sets some fields of a clip; undone by restoring the clip as it was
 * @param {string} description
 * @param {Record<string, import('./schema').JsonSchema>} properties - arguments besides the clip id
 * @param {(command: Command, clip: Clip, project: Project) => string | null} invalid
 * @param {(clip: Clip, command: Command) => Clip} change
 * @returns {CommandDef}
 */
const clipSetter = (
  description,
  properties,
  invalid,
  change,
  required = Object.keys(properties)
) => ({
  description,
  schema: object({ clipId: CLIP_ID, ...properties }, ['clipId', ...required]),
  validate: (project, command) =>
    missingClip(project, command) ?? invalid(command, project.clips[command.clipId], project),
  apply: (project, command) => {
    const clip = project.clips[command.clipId];

    return {
      project: putClip(project, change(clip, command)),
      inverse: [{ type: 'clip.restore', clip }]
    };
  }
});

/** @type {Record<string, CommandDef>} */
export const clipCommands = {
  'clip.add': {
    description: 'Add a clip that plays a region of a library audio',
    schema: object({
      clip: object(
        {
          id: string('optional: id for the clip'),
          rowId: string('row to put it in'),
          audioId: string('library audio it plays (list_library)'),
          label: string('optional: its name'),
          start: SECONDS('where it starts on the timeline, seconds'),
          source: object({
            start: SECONDS('where its region starts in the audio, seconds'),
            end: SECONDS('where its region ends in the audio, seconds')
          }),
          stretch: STRETCH,
          pitch: PITCH,
          gain: GAIN,
          pan: PAN,
          muted: boolean('optional: plays nothing'),
          fadeIn: SECONDS('optional: fade-in length, seconds'),
          fadeOut: SECONDS('optional: fade-out length, seconds'),
          fadeInCurve: oneOf('optional: fade-in shape', CURVES),
          fadeOutCurve: oneOf('optional: fade-out shape', CURVES),
          eq: { ...EQ, description: 'optional: its EQ' },
          gate: { ...GATE, description: 'optional: its gate' },
          compressor: { ...COMPRESSOR, description: 'optional: its compressor' },
          deesser: { ...DEESSER, description: 'optional: its de-esser' },
          automation: {
            type: 'object',
            description: 'optional: its lanes, by parameter (clip.setAutomation)',
            propertyNames: { enum: AUTOMATION_PARAMS }
          },
          output: { ...OUTPUT, description: 'optional: the bus it goes to (default Master)' },
          sends: list(
            `optional: part of it sent to other buses, after its effects, at most ${LIMITS.MAX_SENDS}`,
            object({ to: string('the bus it goes to'), gain: SEND_GAIN })
          )
        },
        ['rowId', 'audioId', 'source', 'start']
      )
    }),
    prepare: (_project, command) => ({
      ...command,
      clip: createClip({ ...command.clip, id: command.clip?.id ?? newId() })
    }),
    validate: (project, { clip }) =>
      project.clips[clip.id] ? `A clip with id "${clip.id}" exists` : invalidClip(project, clip),
    apply: (project, { clip }) => ({
      project: putClip(project, withFittedFades(clip)),
      inverse: [{ type: 'clip.remove', clipId: clip.id }]
    })
  },

  'clip.remove': {
    description: 'Remove a clip',
    schema: object({ clipId: CLIP_ID }),
    validate: missingClip,
    apply: (project, { clipId }) => ({
      project: dropClip(project, clipId),
      inverse: [{ type: 'clip.add', clip: project.clips[clipId] }]
    })
  },

  'clip.restore': {
    description: 'Put a clip back as it was',
    schema: object({ clip: { type: 'object', description: 'the clip as it was' } }),
    internal: true,
    validate: (project, { clip }) =>
      project.clips[clip?.id] ? invalidClip(project, clip) : `No clip with id "${clip?.id}"`,
    apply: (project, { clip }) => ({
      project: putClip(project, clip),
      inverse: [{ type: 'clip.restore', clip: project.clips[clip.id] }]
    })
  },

  'clip.move': {
    description: 'Move a clip on the timeline, and to another row if given',
    schema: object(
      {
        clipId: CLIP_ID,
        start: SECONDS('new start on the timeline, seconds'),
        rowId: string('optional: the row to move it to')
      },
      ['clipId', 'start']
    ),
    validate: (project, command) =>
      missingClip(project, command) ??
      (!isFiniteNumber(command.start) || command.start < 0
        ? 'start must be 0 or more seconds'
        : command.rowId !== undefined && !hasRow(project, command.rowId)
          ? `No row with id "${command.rowId}"`
          : null),
    apply: (project, { clipId, start, rowId }) => {
      const clip = project.clips[clipId];

      return {
        project: putClip(project, { ...clip, start, rowId: rowId ?? clip.rowId }),
        inverse: [{ type: 'clip.move', clipId, start: clip.start, rowId: clip.rowId }]
      };
    }
  },

  'clip.split': {
    description: 'Split a clip in two at a time on the timeline',
    schema: object(
      {
        clipId: CLIP_ID,
        time: SECONDS('where to split, timeline seconds inside the clip'),
        ids: PIECE_IDS
      },
      ['clipId', 'time']
    ),
    prepare: (_project, command) => ({ ...command, ids: command.ids ?? [newId(), newId()] }),
    validate: (project, command) => {
      const clip = project.clips[command.clipId];

      if (!clip) {
        return missingClip(project, command);
      }

      const at = command.time - clip.start;

      return isFiniteNumber(command.time) &&
        at >= LIMITS.MIN_CLIP_DURATION &&
        clipDuration(clip) - at >= LIMITS.MIN_CLIP_DURATION
        ? null
        : `time must be inside the clip, at least ${LIMITS.MIN_CLIP_DURATION} s from its ends`;
    },
    apply: (project, { clipId, time, ids }) => {
      const clip = project.clips[clipId];
      const at = time - clip.start;

      return replaceWithPieces(project, clip, [
        piece(clip, 0, at, ids[0]),
        piece(clip, at, clipDuration(clip), ids[1])
      ]);
    }
  },

  'clip.cut': {
    description:
      'Remove a stretch of time from a clip; the parts before and after it stay as clips',
    schema: object(
      {
        clipId: CLIP_ID,
        from: SECONDS('where the cut starts, timeline seconds'),
        to: SECONDS('where it ends, timeline seconds'),
        ids: PIECE_IDS
      },
      ['clipId', 'from', 'to']
    ),
    prepare: (_project, command) => ({ ...command, ids: command.ids ?? [newId(), newId()] }),
    validate: (project, command) => {
      const clip = project.clips[command.clipId];

      if (!clip) {
        return missingClip(project, command);
      }

      const { from, to } = command;

      return isFiniteNumber(from) &&
        isFiniteNumber(to) &&
        from < to &&
        to > clip.start &&
        from < clipEnd(clip)
        ? null
        : 'from and to must be a stretch of time that overlaps the clip';
    },
    apply: (project, { clipId, from, to, ids }) => {
      const clip = project.clips[clipId];
      const duration = clipDuration(clip);
      const cutFrom = Math.max(0, from - clip.start);
      const cutTo = Math.min(duration, to - clip.start);
      const parts = [];

      // Leftovers too short to hear are dropped with the cut
      if (cutFrom >= LIMITS.MIN_CLIP_DURATION) {
        parts.push(piece(clip, 0, cutFrom, ids[0]));
      }

      if (duration - cutTo >= LIMITS.MIN_CLIP_DURATION) {
        parts.push(piece(clip, cutTo, duration, ids[1]));
      }

      return replaceWithPieces(project, clip, parts);
    }
  },

  'clip.duplicate': {
    description:
      'Copy a clip at the same time: to the row below when it is free there, else to a new row below',
    schema: object(
      {
        clipId: CLIP_ID,
        id: string('optional: id for the copy'),
        rowId: string('optional: the row to put it in')
      },
      ['clipId']
    ),
    prepare: (project, command) => {
      const clip = project.clips[command.clipId];
      const prepared = { ...command, id: command.id ?? newId() };

      if (!clip || command.rowId) {
        return prepared;
      }

      const below = project.rows[rowIndex(project, clip.rowId) + 1];

      if (below && isRowFree(project, below.id, clip.start, clipEnd(clip))) {
        return { ...prepared, rowId: below.id };
      }

      return { ...prepared, rowId: newId(), newRow: true };
    },
    validate: (project, command) =>
      missingClip(project, command) ??
      (project.clips[command.id]
        ? `A clip with id "${command.id}" exists`
        : command.newRow || hasRow(project, command.rowId)
          ? null
          : `No row with id "${command.rowId}"`),
    apply: (project, { clipId, id, rowId, newRow }) => {
      const clip = project.clips[clipId];
      let next = project;
      /** @type {Command[]} */
      const inverse = [{ type: 'clip.remove', clipId: id }];

      if (newRow) {
        const rows = [...project.rows];
        rows.splice(rowIndex(project, clip.rowId) + 1, 0, { id: rowId });
        next = { ...project, rows };
        inverse.push({ type: 'row.remove', rowId });
      }

      return { project: putClip(next, { ...clip, id, rowId }), inverse };
    }
  },

  'clip.toStems': {
    description:
      "Put a song's stems in place of one of its clips: the first in its row, the others in new rows right below, each as the clip was (region, time, stretch, pitch, volume, fades, effects), each going to a bus of its own (one per stem of a separation: give the same busIds for each clip of the song)",
    schema: object(
      {
        clipId: CLIP_ID,
        stems: list(
          "the stems, in their order: library audio of the same length as the clip's",
          object(
            {
              audioId: string('library audio of the stem'),
              label: string('optional: its name'),
              icon: oneOf("optional: what it carries, its bus's icon in the Mixer", BUS_ICONS)
            },
            ['audioId']
          )
        ),
        ids: list("optional: ids for the stems' clips", string('id')),
        rowIds: list('optional: ids for the rows of all but the first', string('id')),
        busIds: list(
          'optional: the bus of each stem: one there, or a new one named after the stem, going where the clip went',
          string('id')
        )
      },
      ['clipId', 'stems']
    ),
    prepare: (_project, command) => {
      const count = command.stems?.length ?? 0;
      return {
        ...command,
        ids: command.ids ?? Array.from({ length: count }, () => newId()),
        rowIds: command.rowIds ?? Array.from({ length: Math.max(0, count - 1) }, () => newId()),
        busIds: command.busIds ?? Array.from({ length: count }, () => newId())
      };
    },
    validate: (project, command) => {
      const missing = missingClip(project, command);
      if (missing) return missing;
      const { stems, ids, rowIds } = command;
      if (!Array.isArray(stems) || stems.length === 0) return 'stems must list at least one stem';
      if (stems.some(stem => typeof stem?.audioId !== 'string' || !stem.audioId)) {
        return 'each stem needs its audioId';
      }
      if (ids.length !== stems.length) return 'ids must be one per stem';
      if (rowIds.length !== stems.length - 1) return 'rowIds must be one per stem but the first';
      if (command.busIds.length !== stems.length) return 'busIds must be one per stem';
      const taken = ids.find(id => project.clips[id]);
      if (taken) return `A clip with id "${taken}" exists`;
      const row = rowIds.find(id => hasRow(project, id));
      if (row) return `A row with id "${row}" exists`;
      const made = new Set(command.busIds.filter(id => !busOf(project, id))).size;
      return busesOf(project).length + made > LIMITS.MAX_BUSES
        ? `At most ${LIMITS.MAX_BUSES} buses, Master included: the stems need ${made} more`
        : null;
    },
    apply: (project, { clipId, stems, ids, rowIds, busIds }) => {
      const clip = project.clips[clipId];
      const rows = [...project.rows];
      rows.splice(rowIndex(project, clip.rowId) + 1, 0, ...rowIds.map(id => ({ id })));
      let next = dropClip({ ...project, rows }, clipId);
      /** @type {string[]} */
      const made = [];
      stems.forEach(({ audioId, label, icon }, index) => {
        const busId = busIds[index];
        // One bus per stem of the separation, going where the clip went
        if (!busOf(next, busId)) {
          const buses = [...busesOf(next)];
          const name = label || `${LABEL.STEM} ${index + 1}`;
          buses.splice(
            defaultBusIndex(next, 'bus'),
            0,
            createBus({ id: busId, name, output: clip.output, ...(icon && { icon }) })
          );
          next = { ...next, buses };
          made.push(busId);
        }
        next = putClip(next, {
          ...clip,
          id: ids[index],
          rowId: index === 0 ? clip.rowId : rowIds[index - 1],
          audioId,
          label: label ?? clip.label,
          output: busId
        });
      });

      // Undone: the stems go, then their empty rows and the buses made for them, then the clip
      // is back in its row
      return {
        project: next,
        inverse: [
          ...ids.map(id => ({ type: 'clip.remove', clipId: id })),
          ...rowIds.map(rowId => ({ type: 'row.remove', rowId })),
          ...made.map(busId => ({ type: 'bus.remove', busId })),
          { type: 'clip.add', clip }
        ]
      };
    }
  },

  'clip.setStretch': clipSetter(
    'Play a clip faster or slower: its length becomes its region times the stretch',
    { stretch: STRETCH },
    ({ stretch }) =>
      isFiniteNumber(stretch) && stretch >= LIMITS.MIN_STRETCH && stretch <= LIMITS.MAX_STRETCH
        ? null
        : `stretch must be ${LIMITS.MIN_STRETCH} to ${LIMITS.MAX_STRETCH}`,
    (clip, { stretch }) => withFittedFades({ ...clip, stretch: fitStretch(stretch) })
  ),

  'clip.setPitch': clipSetter(
    'Shift the pitch of a clip',
    { pitch: PITCH },
    ({ pitch }) => invalidPitch(pitch),
    (clip, { pitch }) => ({ ...clip, pitch })
  ),

  'clip.setGain': clipSetter(
    'Set the volume of a clip',
    { gain: GAIN },
    ({ gain }) => invalidGain(gain),
    (clip, { gain }) => ({ ...clip, gain })
  ),

  'clip.setPan': clipSetter(
    'Place a clip between the left and right speakers',
    { pan: PAN },
    ({ pan }) => invalidPan(pan),
    (clip, { pan }) => ({ ...clip, pan })
  ),

  'clip.setEq': clipSetter(
    "Set a clip's EQ, or remove it with eq: null",
    { eq: EQ },
    ({ eq }) => (eq === null ? null : invalidEq(eq)),
    (clip, { eq }) =>
      eq ? { ...clip, eq: cleanEq(eq) } : { ...clip, eq: null, automation: dropLanesOf(clip, 'eq') }
  ),
  'clip.setGate': clipSetter(
    "Set a clip's gate (before its EQ), or remove it with gate: null",
    { gate: GATE },
    ({ gate }) => (gate === null ? null : invalidGate(gate)),
    (clip, { gate }) =>
      gate
        ? { ...clip, gate: cleanGate(gate) }
        : { ...clip, gate: null, automation: dropLanesOf(clip, 'gate') }
  ),
  'clip.setCompressor': clipSetter(
    "Set a clip's compressor (after its EQ, or before it), or remove it with compressor: null",
    { compressor: COMPRESSOR },
    ({ compressor }) => (compressor === null ? null : invalidCompressor(compressor)),
    (clip, { compressor }) =>
      compressor
        ? { ...clip, compressor: cleanCompressor(compressor) }
        : { ...clip, compressor: null, automation: dropLanesOf(clip, 'compressor') }
  ),
  'clip.setDeesser': clipSetter(
    "Set a clip's de-esser (last in its chain), or remove it with deesser: null",
    { deesser: DEESSER },
    ({ deesser }) => (deesser === null ? null : invalidDeesser(deesser)),
    (clip, { deesser }) =>
      deesser
        ? { ...clip, deesser: cleanDeesser(deesser) }
        : { ...clip, deesser: null, automation: dropLanesOf(clip, 'deesser') }
  ),

  'clip.setAutomation': clipSetter(
    "Set one automation lane of a clip (ADR 027), or remove it with points: null. A point is [seconds of the library audio, offset from the clip's value], so it stays on the same sound through trims, splits and speed changes",
    { param: PARAM, points: LANE },
    ({ param, points }, clip) =>
      !AUTOMATABLE[param]
        ? `param must be one of ${AUTOMATION_PARAMS.join(', ')}`
        : points === null
          ? null
          : (invalidLane(param, points) ?? missingSlot(clip, param)),
    (clip, { param, points }) => ({
      ...clip,
      automation:
        points === null
          ? withoutLanes(clip.automation ?? {}, name => name === param)
          : { ...clip.automation, [param]: cleanLane(points) }
    })
  ),
  'clip.setInRange': clipSetter(
    "Change a clip's parameters in a range of the timeline only (ADR 027): for each, fields (the value wanted inside, in the clip's units; a switch true or false) or offsets (the deviation: dB for gain, octaves for the de-esser's frequency, the field's unit otherwise). Outside the range the clip plays as it did, joined by 20 ms ramps outside it; the clip's own value inside clears the range",
    {
      range: object({
        start: number('timeline seconds'),
        end: number('timeline seconds, after start')
      }),
      fields: PARAM_VALUES('optional: the value wanted inside the range, by parameter'),
      offsets: PARAM_VALUES('optional: the deviation inside the range, by parameter (numbers only)')
    },
    (command, clip) => {
      const result = rangeLanes(clip, command);
      return 'error' in result ? result.error : null;
    },
    (clip, command) => {
      const result = rangeLanes(clip, command);
      if ('error' in result) return clip;
      const automation = { ...clip.automation };
      for (const [param, lane] of Object.entries(result.lanes)) {
        if (lane) automation[param] = lane;
        else delete automation[param];
      }
      return { ...clip, automation };
    },
    ['range']
  ),

  'clip.setMuted': clipSetter(
    'Mute or unmute a clip; it keeps its volume',
    { muted: boolean('true to play nothing, false to play it') },
    ({ muted }) => (typeof muted === 'boolean' ? null : 'muted must be true or false'),
    (clip, { muted }) => ({ ...clip, muted })
  ),

  'clip.rename': clipSetter(
    'Rename a clip',
    { label: string('the new name') },
    ({ label }) => (typeof label === 'string' ? null : 'label must be text'),
    (clip, { label }) => ({ ...clip, label })
  ),

  'clip.setOutput': clipSetter(
    'Send a clip to a bus (Master by default)',
    { output: OUTPUT },
    ({ output }, _clip, project) =>
      busOf(project, output) ? null : `No bus with id "${output}" to go to`,
    (clip, { output }) => ({ ...clip, output })
  ),

  'clip.setSend': clipSetter(
    'Send part of a clip, after its effects and pan, to a bus; or stop it with gain: null',
    {
      to: string('the bus it goes to'),
      gain: { anyOf: [SEND_GAIN, { type: 'null' }], description: 'dB, or null to remove it' }
    },
    ({ to, gain }, clip, project) => {
      const sends = clip.sends ?? [];
      if (gain === null)
        return sends.some(send => send.to === to) ? null : `The clip sends nothing to "${to}"`;
      const others = sends.filter(send => send.to !== to);
      return invalidSendGain(gain) ?? invalidSends(project, [...others, { to, gain }], null);
    },
    (clip, { to, gain }) => {
      const sends = clip.sends ?? [];
      const was = sends.find(send => send.to === to);
      if (gain === null) return { ...clip, sends: sends.filter(send => send !== was) };
      const send = { to, gain };
      return {
        ...clip,
        sends: was ? sends.map(each => (each === was ? send : each)) : [...sends, send]
      };
    }
  ),

  'clip.setFades': clipSetter(
    'Set the fade in and out of a clip; a fade takes only the room the other leaves',
    {
      fadeIn: SECONDS('optional: fade-in length, seconds'),
      fadeOut: SECONDS('optional: fade-out length, seconds'),
      fadeInCurve: oneOf('optional: fade-in shape', CURVES),
      fadeOutCurve: oneOf('optional: fade-out shape', CURVES)
    },
    command => invalidFades(command),
    (clip, { fadeIn, fadeOut, fadeInCurve, fadeOutCurve }) => {
      const duration = clipDuration(clip);
      const next = {
        ...clip,
        ...(fadeIn !== undefined && { fadeIn }),
        ...(fadeOut !== undefined && { fadeOut }),
        ...(fadeInCurve !== undefined && { fadeInCurve }),
        ...(fadeOutCurve !== undefined && { fadeOutCurve })
      };

      // The fade being set takes only the room the other one leaves
      if (fadeIn !== undefined && fadeOut === undefined) {
        next.fadeIn = Math.min(next.fadeIn, duration - next.fadeOut);
      } else if (fadeOut !== undefined && fadeIn === undefined) {
        next.fadeOut = Math.min(next.fadeOut, duration - next.fadeIn);
      }

      return withFittedFades(next);
    },
    []
  )
};
