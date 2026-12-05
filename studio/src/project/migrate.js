// @ts-check

/**
 * Saved projects to the current model (ADR 008). Version 1 is the flat list of
 * timeline clips the app saved until now (`tracks`), with `markers`; version 2 is the project
 * document with pan played by a PannerNode, version 3 by a StereoPannerNode; version 4 adds edge
 * fades, on for every project saved before (ADR 015); version 5 the clips' dynamics slots, empty
 * in every project saved before (ADR 017); version 6 their automation, none before (ADR 027);
 * version 7 buses: Master alone, transparent, and every clip going to it (ADR 028).
 * @typedef {import('./model').Project} Project
 * @typedef {import('./model').Clip} Clip
 */
import { DEFAULT_FADE_CURVE, fadesFromVolumeData, fitFades } from './fades';
import { createProject, fitStretch, newId, PROJECT_VERSION } from './model';
import { MASTER, createMaster } from './buses';

/** A clip's effect slots, automation and routing in a project saved before they existed */
const EMPTY_SLOTS = {
  eq: null,
  gate: null,
  compressor: null,
  deesser: null,
  automation: {},
  output: MASTER,
  sends: []
};

/**
 * A pan saved before version 3, which a PannerNode played at the position (x, 0, 1 − |x|):
 * the StereoPannerNode position that sounds the same, atan(x / (1 − |x|)) / (π / 2)
 * @param {number} pan - -1 to 1
 */
export const pannerToStereoPan = pan => Math.atan(pan / (1 - Math.abs(pan))) / (Math.PI / 2);

/**
 * A clip's fades as saved. Clips saved before fades existed carry only the volume data
 * of the old envelope editor: the fades are read back from it.
 * @param {Record<string, any>} flat
 * @param {number} duration - clip seconds
 * @returns {import('./fades').Fades}
 */
const savedFades = (flat, duration) => {
  if (flat.fadeIn === undefined && flat.fadeOut === undefined) {
    return fadesFromVolumeData(flat.volumeValues, duration);
  }

  return fitFades(
    {
      fadeIn: flat.fadeIn ?? 0,
      fadeOut: flat.fadeOut ?? 0,
      fadeInCurve: flat.fadeInCurve ?? DEFAULT_FADE_CURVE,
      fadeOutCurve: flat.fadeOutCurve ?? DEFAULT_FADE_CURVE
    },
    duration
  );
};

/**
 * Where a saved clip's region starts in its library audio. Clips saved before regions
 * were stored described it with several fields, each wrong in some case:
 * `startTimeBuffer` is 0 once a stored render was reloaded, `start` is off by a second
 * on copies. The timeline length and the stretch were always right.
 * @param {Record<string, any>} flat
 * @returns {number}
 */
const savedSourceStart = flat => {
  if (Number.isFinite(flat.sourceStart)) {
    return flat.sourceStart;
  }

  const { derivedId, start, startTimeBuffer } = flat;

  if (!derivedId && Number.isFinite(startTimeBuffer) && startTimeBuffer >= 0) {
    return startTimeBuffer;
  }

  return Number.isFinite(start) && start >= 0 ? start : 0;
};

/**
 * The region of its library audio a saved clip plays, in seconds of that audio
 * @param {Record<string, any>} flat
 * @returns {{ start: number, end: number }}
 */
const savedSource = flat => {
  const start = savedSourceStart(flat);
  const end = flat.sourceEnd ?? start + (flat.durationTime ?? 0) / (flat.stretchFactor || 1);

  return { start, end };
};

/**
 * Markers as saved beside the clips
 * @param {Array<Record<string, any>> | undefined} markers
 * @returns {import('./model').Marker[]}
 */
const savedMarkers = (markers = []) =>
  markers
    .map(marker => ({
      id: marker.id ? String(marker.id) : newId(),
      time: Math.max(0, marker.time ?? 0),
      label: marker.label ?? '',
      type: /** @type {'user' | 'scene'} */ (marker.type === 'scene' ? 'scene' : 'user')
    }))
    .sort((a, b) => a.time - b.time);

/**
 * @param {Record<string, any>} saved - the project as saved: version 1 to 7
 * @param {{ video?: Project['video'] }} [facts] - what the loader knows about the video
 * @returns {{ project: Project }} - stored renders of version 1 (derivedId) are not kept:
 *   renders are a cache under ids of their own, made again when first played
 */
export function migrateProject(saved = {}, { video } = {}) {
  // Saved with the project document (the saved state keeps it under `project`)
  const document = saved.project ?? (saved.version >= 2 ? saved : null);

  if (document?.version >= 2) {
    // Saved while markers were still kept beside the document
    const markers = document.markers?.length ? document.markers : savedMarkers(saved.markers);

    // Clips saved before clips had an EQ (ADR 014), dynamics (ADR 017) or automation (ADR 027)
    // have none; before version 3 their pan was played by a PannerNode
    const clips = Object.fromEntries(
      Object.entries(document.clips ?? {}).map(([id, clip]) => [
        id,
        document.version < 3
          ? { ...EMPTY_SLOTS, ...clip, pan: pannerToStereoPan(clip.pan ?? 0) }
          : { ...EMPTY_SLOTS, ...clip }
      ])
    );

    return {
      project: {
        ...createProject(),
        ...document,
        version: PROJECT_VERSION,
        edgeFades: document.edgeFades ?? true,
        buses: document.buses ?? [createMaster()],
        clips,
        markers,
        ...(video !== undefined && { video })
      }
    };
  }

  const project = createProject();
  /** @type {Record<string, Clip>} */
  const clips = {};
  /** @type {string[]} */
  const rowIds = [];

  for (const flat of saved.tracks ?? []) {
    // Rows in the order their first clip was saved; a clip without one gets its own
    const rowId = flat.groupId || newId();

    if (!rowIds.includes(rowId)) {
      rowIds.push(rowId);
    }

    const source = savedSource(flat);
    const stretch = fitStretch(flat.stretchFactor ?? 1);
    const duration = (source.end - source.start) * stretch;
    const id = flat.id ? String(flat.id) : newId();

    clips[id] = {
      id,
      rowId,
      audioId: String(flat.idTrack),
      label: flat.label ?? '',
      start: flat.startTime ?? 0,
      source,
      stretch,
      pitch: flat.pitch ?? 0,
      gain: flat.gain ?? 1,
      pan: pannerToStereoPan(flat.panValue ?? 0),
      muted: Boolean(flat.muted),
      ...savedFades(flat, duration),
      ...EMPTY_SLOTS
    };
  }

  return {
    project: {
      ...project,
      video: video ?? null,
      bpm: saved.bpm ?? project.bpm,
      rows: rowIds.map(id => ({ id })),
      clips,
      markers: savedMarkers(saved.markers)
    }
  };
}
