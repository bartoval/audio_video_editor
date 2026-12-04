// @ts-check

/**
 * Commands on the project as a whole.
 * @typedef {import('./helpers').CommandDef} CommandDef
 */
import { isFiniteNumber, LIMITS } from '../model';
import { boolean, number, object, string } from './schema';

/** @type {Record<string, CommandDef>} */
export const projectCommands = {
  'project.setBpm': {
    description: 'Set the tempo of the snapping grid',
    schema: object({
      bpm: number('beats per minute', { minimum: LIMITS.MIN_BPM, maximum: LIMITS.MAX_BPM })
    }),
    validate: (_project, { bpm }) =>
      isFiniteNumber(bpm) && bpm >= LIMITS.MIN_BPM && bpm <= LIMITS.MAX_BPM
        ? null
        : `bpm must be ${LIMITS.MIN_BPM} to ${LIMITS.MAX_BPM}`,
    apply: (project, { bpm }) => ({
      project: { ...project, bpm },
      inverse: [{ type: 'project.setBpm', bpm: project.bpm }]
    })
  },

  'project.setEdgeFades': {
    description:
      'Turn on or off the short fade (4 ms) at each clip edge whose own fade is shorter, so that no cut clicks',
    schema: object({ enabled: boolean('whether clip edges get the short fade') }),
    validate: (_project, { enabled }) =>
      typeof enabled === 'boolean' ? null : 'enabled must be true or false',
    apply: (project, { enabled }) => ({
      project: { ...project, edgeFades: enabled },
      inverse: [{ type: 'project.setEdgeFades', enabled: project.edgeFades }]
    })
  },

  // Facts of the video file, set when it loads or is deleted: not undoable (the file
  // change cannot be undone), not offered to an agent
  'project.setVideo': {
    description: 'The project has a video: its length and proportions',
    internal: true,
    schema: object({
      video: object({
        duration: number('length, seconds', { minimum: 0 }),
        displayAspectRatio: string('proportions, such as "16:9"')
      })
    }),
    validate: (_project, { video }) =>
      isFiniteNumber(video?.duration) &&
      video.duration > 0 &&
      typeof video.displayAspectRatio === 'string'
        ? null
        : 'video needs a duration above 0 seconds and a displayAspectRatio',
    apply: (project, { video }) => ({
      project: {
        ...project,
        video: { duration: video.duration, displayAspectRatio: video.displayAspectRatio }
      },
      inverse: [
        project.video
          ? { type: 'project.setVideo', video: project.video }
          : { type: 'project.clearVideo' }
      ]
    })
  },

  'project.clearVideo': {
    description: 'The project has no video any more',
    internal: true,
    schema: object({}),
    validate: () => null,
    apply: project => ({
      project: { ...project, video: null },
      inverse: project.video ? [{ type: 'project.setVideo', video: project.video }] : []
    })
  }
};
