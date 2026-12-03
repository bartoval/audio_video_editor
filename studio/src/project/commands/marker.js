// @ts-check

/**
 * Marker commands. Markers are points on the timeline: placed by hand, or found by
 * scene detection.
 * @typedef {import('../model').Project} Project
 * @typedef {import('../model').Marker} Marker
 * @typedef {import('./helpers').CommandDef} CommandDef
 */
import { isFiniteNumber, LIMITS, newId } from '../model';
import { withMarkers } from './helpers';
import { list, number, object, oneOf, string } from './schema';

const MARKER_ID = string('id of the marker');
const TIME = number('timeline seconds', { minimum: 0 });

/** @param {Project} project @param {number} time @param {string} [ignoreId] */
const markerNear = (project, time, ignoreId) =>
  project.markers.find(
    marker => marker.id !== ignoreId && Math.abs(marker.time - time) < LIMITS.MARKER_SPACING
  );

/** @param {Project} project @param {string} markerId */
const missingMarker = (project, markerId) =>
  project.markers.some(marker => marker.id === markerId) ? null : `No marker with id "${markerId}"`;

/** @param {number} time */
const invalidTime = time =>
  isFiniteNumber(time) && time >= 0 ? null : 'time must be 0 or more seconds';

/** Label of a scene marker: "Scene Cut @1:05" */
const sceneLabel = (time, type = 'cut') => {
  const minutes = Math.floor(time / 60);
  const seconds = String(Math.floor(time % 60)).padStart(2, '0');

  return `Scene ${type === 'fade' ? 'Fade' : 'Cut'} @${minutes}:${seconds}`;
};

/**
 * @param {Project} project
 * @param {string} markerId
 * @param {Partial<Marker>} changes
 */
const changeMarker = (project, markerId, changes) =>
  withMarkers(
    project,
    project.markers.map(marker => (marker.id === markerId ? { ...marker, ...changes } : marker))
  );

/** @type {Record<string, CommandDef>} */
export const markerCommands = {
  'marker.add': {
    description: 'Add a marker at a time on the timeline',
    schema: object({
      marker: object(
        {
          id: string('optional: id of the marker'),
          time: TIME,
          label: string('optional: its name')
        },
        ['time']
      )
    }),
    prepare: (_project, command) => ({
      ...command,
      marker: {
        label: '',
        type: 'user',
        ...command.marker,
        id: command.marker?.id ?? newId()
      }
    }),
    validate: (project, { marker }) =>
      invalidTime(marker.time) ??
      (project.markers.some(other => other.id === marker.id)
        ? `A marker with id "${marker.id}" exists`
        : markerNear(project, marker.time)
          ? `A marker is already at ${marker.time} s`
          : null),
    apply: (project, { marker }) => ({
      project: withMarkers(project, [...project.markers, marker]),
      inverse: [{ type: 'marker.remove', markerId: marker.id }]
    })
  },

  'marker.move': {
    description: 'Move a marker',
    schema: object({ markerId: MARKER_ID, time: TIME }),
    validate: (project, { markerId, time }) =>
      missingMarker(project, markerId) ??
      invalidTime(time) ??
      (markerNear(project, time, markerId) ? `A marker is already at ${time} s` : null),
    apply: (project, { markerId, time }) => ({
      project: changeMarker(project, markerId, { time }),
      inverse: [
        { type: 'marker.move', markerId, time: project.markers.find(m => m.id === markerId)?.time }
      ]
    })
  },

  'marker.rename': {
    description: 'Rename a marker',
    schema: object({ markerId: MARKER_ID, label: string('the new name') }),
    validate: (project, { markerId, label }) =>
      missingMarker(project, markerId) ?? (typeof label === 'string' ? null : 'label must be text'),
    apply: (project, { markerId, label }) => ({
      project: changeMarker(project, markerId, { label }),
      inverse: [
        {
          type: 'marker.rename',
          markerId,
          label: project.markers.find(m => m.id === markerId)?.label
        }
      ]
    })
  },

  'marker.remove': {
    description: 'Remove a marker',
    schema: object({ markerId: MARKER_ID }),
    validate: (project, { markerId }) => missingMarker(project, markerId),
    apply: (project, { markerId }) => ({
      project: withMarkers(
        project,
        project.markers.filter(marker => marker.id !== markerId)
      ),
      inverse: [{ type: 'marker.add', marker: project.markers.find(m => m.id === markerId) }]
    })
  },

  'marker.setScenes': {
    description:
      'Mark the cuts scene detection found. They replace the scene markers of an earlier detection; markers placed by hand stay, and a scene where a marker already is is skipped.',
    schema: object({
      scenes: list(
        'the cuts found',
        object({ time: TIME, type: oneOf('optional: how the scene changes', ['cut', 'fade']) }, [
          'time'
        ])
      )
    }),
    prepare: (_project, command) => ({
      ...command,
      scenes: (command.scenes ?? []).map(scene => ({ ...scene, id: scene.id ?? newId() }))
    }),
    validate: (_project, { scenes }) =>
      Array.isArray(scenes) && scenes.every(scene => invalidTime(scene?.time) === null)
        ? null
        : 'scenes must be a list of { time } with times of 0 or more seconds',
    apply: (project, { scenes }) => {
      /** @type {Marker[]} */
      const markers = project.markers.filter(marker => marker.type !== 'scene');

      for (const scene of scenes) {
        if (!markers.some(marker => Math.abs(marker.time - scene.time) < LIMITS.MARKER_SPACING)) {
          markers.push({
            id: scene.id,
            time: scene.time,
            label: sceneLabel(scene.time, scene.type),
            type: 'scene'
          });
        }
      }

      return {
        project: withMarkers(project, markers),
        inverse: [{ type: 'marker.restoreAll', markers: project.markers }]
      };
    }
  },

  'marker.restoreAll': {
    description: 'Put the markers back as they were',
    schema: object({ markers: list('every marker', { type: 'object' }) }),
    internal: true,
    validate: (_project, { markers }) => (Array.isArray(markers) ? null : 'markers must be a list'),
    apply: (project, { markers }) => ({
      project: withMarkers(project, markers),
      inverse: [{ type: 'marker.restoreAll', markers: project.markers }]
    })
  }
};
