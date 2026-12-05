// @ts-check

import { renderId } from '../lib/audio/renderId';
import { clipDuration } from './selectors';
import { sourceToClip } from './automation';
import { MASTER, busesOf, processingOrder, soloed } from './buses';

export { MASTER };

/**
 * The mix (ADR 015): a plain description of what to play, made from the project and the
 * session's solo. The audio engine reads only this, never the project.
 */

/**
 * @typedef {import('./model').Project} Project
 * @typedef {import('./model').Clip} Clip
 * @typedef {import('./fades').FadeCurve} FadeCurve
 * @typedef {import('./eq').Eq} Eq
 * @typedef {import('./dynamics').Gate} Gate
 * @typedef {import('./dynamics').Compressor} Compressor
 * @typedef {import('./dynamics').Deesser} Deesser
 */

/**
 * An effect a clip plays through (ADR 015), in the clip's slot order (ADR 017)
 * @typedef {{ id: 'gate', type: 'gate', params: Gate }
 *   | { id: 'eq', type: 'eq', params: Eq }
 *   | { id: 'compressor', type: 'compressor', params: Compressor }
 *   | { id: 'deesser', type: 'deesser', params: Deesser }} Insert
 */

/**
 * Audio a clip plays: a whole library file, or a region of it rendered at a stretch and pitch
 * @typedef {Object} SourceMix
 * @property {string} audioId
 * @property {{ start: number, end: number } | null} region - null: the whole file
 * @property {number} stretch
 * @property {number} pitch
 */

/**
 * @typedef {Object} ClipMix
 * @property {string} source - a key of the mix's sources
 * @property {number} start - timeline seconds
 * @property {number} offset - where the clip starts in its source's audio, seconds
 * @property {number} duration - how long it plays, seconds
 * @property {number} gain
 * @property {number} pan
 * @property {boolean} muted
 * @property {{ in: number, out: number, inCurve: FadeCurve, outCurve: FadeCurve }} fades
 * @property {Insert[]} inserts - gate, EQ, compressor (or compressor, EQ), de-esser: those that
 *   are set and on (or whose switch is automated), and the EQ whenever it is set
 * @property {Record<string, Array<[number, number]>>} automation - lanes by parameter (ADR 027),
 *   their points in clip seconds: [seconds from the clip's start, offset from the clip's value in
 *   the parameter's scale (a switch: 0 or 1)]. The mixer resolves the values from them with its
 *   own math, the same bits in every runtime.
 * @property {string} output - a bus id
 * @property {Array<{ to: string, gain: number }>} sends - to buses, dB, after its chain and pan
 */

/**
 * A bus as the mixer plays it (ADR 028)
 * @typedef {Object} BusMix
 * @property {string} name
 * @property {'master' | 'bus' | 'return'} kind
 * @property {number} gain - linear
 * @property {number} pan
 * @property {boolean} muted - its own mute: silent at its output and post-fader sends; its
 *   pre-fader sends still play
 * @property {Array<{ id: string, type: string, params: Record<string, any> }>} inserts - its
 *   effects in order, each with its switch in `params.on`
 * @property {Array<{ to: string, gain: number, pre: boolean }>} sends - dB
 * @property {string | null} output - null: the speakers
 * @property {boolean} fed - a clip that plays reaches it, by routes no mute or solo cuts
 * @property {boolean} heard - false when a solo leaves it out (it sends nothing anywhere, its
 *   pre-fader sends included) or when nothing it plays can reach the speakers: either way it can
 *   be skipped, as can a bus nothing feeds
 */

/**
 * @typedef {Object} Mix
 * @property {1} version
 * @property {number} edgeFade - seconds of fade at each clip edge whose own is shorter; 0: none
 * @property {Record<string, SourceMix>} sources
 * @property {Record<string, ClipMix>} clips
 * @property {Record<string, BusMix>} buses
 * @property {string[]} busOrder - the order buses are mixed in: each after those going into it
 *   (ties by id), Master last
 */

/**
 * What a mix plays besides the project: buses soloed in the session (ADR 018)
 * @typedef {{ solo?: string[] }} Session
 */

/** A clip of the mix with the source it plays, under that source's key */
/** @typedef {{ key: string, source: SourceMix, clip: ClipMix }} ClipEntry */

/**
 * A clip's EQ, from its inserts
 * @param {ClipMix} clip
 * @returns {Eq | null}
 */
export const eqOf = clip => clip.inserts.find(insert => insert.type === 'eq')?.params ?? null;

/**
 * A clip's dynamics slot, from its inserts: null when it is empty or off
 * @template {'gate' | 'compressor' | 'deesser'} T
 * @param {ClipMix} clip
 * @param {T} type
 * @returns {Extract<Insert, { type: T }>['params'] | null}
 */
export const insertOf = (clip, type) =>
  /** @type {any} */ (clip.inserts.find(insert => insert.type === type)?.params ?? null);

/**
 * The clip's slots in signal order: gate → EQ ⇄ compressor → de-esser (ADR 017). The EQ is
 * there whenever it is set (its own switch is a bypass the mixer plays); the dynamics only on.
 * @param {Clip} clip
 * @returns {Insert[]}
 */
const insertsOf = ({ gate, eq, compressor, deesser, automation = {} }) => {
  /** @type {Insert[]} */
  const inserts = [];
  // A slot whose switch is automated plays all the time: its lane turns it on and off
  const plays = (/** @type {{ on: boolean } | null} */ slot, /** @type {string} */ name) =>
    Boolean(slot && (slot.on || automation[`${name}.on`]));
  const compressing = plays(compressor, 'compressor') ? compressor : null;
  if (gate && plays(gate, 'gate')) inserts.push({ id: 'gate', type: 'gate', params: gate });
  if (compressing?.place === 'beforeEq') {
    inserts.push({ id: 'compressor', type: 'compressor', params: compressing });
  }
  if (eq) inserts.push({ id: 'eq', type: 'eq', params: eq });
  if (compressing && compressing.place !== 'beforeEq') {
    inserts.push({ id: 'compressor', type: 'compressor', params: compressing });
  }
  if (deesser && plays(deesser, 'deesser')) {
    inserts.push({ id: 'deesser', type: 'deesser', params: deesser });
  }
  return inserts;
};

/**
 * A clip's lanes in clip seconds
 * @param {Clip} clip
 */
const lanesOf = clip =>
  Object.fromEntries(
    Object.entries(clip.automation ?? {}).map(([param, lane]) => [
      param,
      lane.map(
        ([time, offset]) => /** @type {[number, number]} */ ([sourceToClip(clip, time), offset])
      )
    ])
  );

/** The edge fade, s: long enough to take a step's click away, short enough not to be heard */
export const EDGE_FADE = 0.004;

/** Entries already made, by clip object: an unchanged clip keeps its entry */
/** @type {WeakMap<Clip, ClipEntry>} */
const entries = new WeakMap();

/**
 * A clip as the mix plays it. An unstretched clip shares its whole library file and plays a
 * window of it; a stretched or pitched one plays its render of the region (ADR 008).
 * @param {Clip} clip
 * @returns {ClipEntry}
 */
export function clipMix(clip) {
  const known = entries.get(clip);
  if (known) return known;

  const { audioId, source, stretch, pitch } = clip;
  const whole = stretch === 1 && !pitch;
  const key = whole
    ? audioId
    : renderId({ audioId, start: source.start, end: source.end, stretch, pitch });
  const entry = {
    key,
    source: whole
      ? { audioId, region: null, stretch: 1, pitch: 0 }
      : { audioId, region: { start: source.start, end: source.end }, stretch, pitch },
    clip: {
      source: key,
      start: clip.start,
      offset: whole ? source.start : 0,
      duration: clipDuration(clip),
      gain: clip.gain,
      pan: clip.pan,
      muted: clip.muted,
      fades: {
        in: clip.fadeIn,
        out: clip.fadeOut,
        inCurve: clip.fadeInCurve,
        outCurve: clip.fadeOutCurve
      },
      inserts: insertsOf(clip),
      automation: lanesOf(clip),
      output: clip.output ?? MASTER,
      sends: clip.sends ?? []
    }
  };
  entries.set(clip, entry);

  return entry;
}

/** Clips muted by a solo, by their entry: the same object while that lasts */
/** @type {WeakMap<ClipMix, ClipMix>} */
const soloMuted = new WeakMap();

/** Buses as the mix plays them, by bus object and what the rest of the mix made of them */
/** @type {WeakMap<import('./buses').Bus, Map<string, BusMix>>} */
const busEntries = new WeakMap();

/**
 * A bus as the mix plays it; an unchanged bus with the same flags keeps its entry
 * @param {import('./buses').Bus} bus
 * @param {{ muted: boolean, fed: boolean, heard: boolean }} flags
 * @returns {BusMix}
 */
function busMix(bus, { muted, fed, heard }) {
  const key = `${muted}${fed}${heard}`;
  const known = busEntries.get(bus) ?? new Map();
  busEntries.set(bus, known);
  const entry = known.get(key);
  if (entry) return entry;
  /** @type {BusMix} */
  const made = {
    name: bus.name,
    kind: bus.kind,
    gain: bus.gain,
    pan: bus.pan,
    muted,
    inserts: bus.inserts.map(({ id, type, ...params }) => ({ id, type, params })),
    sends: bus.sends,
    output: bus.output,
    fed,
    heard
  };
  known.set(key, made);
  return made;
}

/**
 * The project's mix; with buses soloed, what the solo leaves unheard is muted (ADR 018)
 * @param {Project} project
 * @param {Session} [session]
 * @returns {Mix}
 */
export function mix(project, { solo } = {}) {
  /** @type {Record<string, SourceMix>} */
  const sources = {};
  /** @type {Record<string, ClipMix>} */
  const clips = {};
  const solos = soloed(project, solo);

  for (const [id, clip] of Object.entries(project.clips)) {
    const entry = clipMix(clip);
    sources[entry.key] ??= entry.source;
    let played = entry.clip;
    if (solos && !solos.clips.has(id) && !played.muted) {
      const muted = soloMuted.get(played) ?? { ...played, muted: true };
      soloMuted.set(played, muted);
      played = muted;
    }
    clips[id] = played;
  }

  const list = busesOf(project);
  const byId = new Map(list.map(bus => [bus.id, bus]));
  const busOrder = processingOrder(list);
  const soloedOut = (/** @type {import('./buses').Bus} */ bus) =>
    Boolean(solos && !solos.buses.has(bus.id));
  /**
   * Where a bus's signal goes on: all its routes; only its pre-fader sends while muted; none
   * while a solo leaves it out
   */
  const routes = (/** @type {import('./buses').Bus} */ bus) =>
    soloedOut(bus)
      ? []
      : bus.muted
        ? bus.sends.filter(send => send.pre).map(send => send.to)
        : [...(bus.output === null ? [] : [bus.output]), ...bus.sends.map(send => send.to)];

  // Fed: from the clips that play, through the buses in their order
  const fed = new Set(
    Object.values(clips)
      .filter(clip => !clip.muted)
      .flatMap(clip => [clip.output, ...clip.sends.map(send => send.to)])
  );
  for (const id of busOrder) {
    const bus = byId.get(id);
    if (bus && fed.has(id)) routes(bus).forEach(to => fed.add(to));
  }
  // Heard: back from the speakers, through the buses in reverse
  /** @type {Set<string>} */
  const heard = new Set();
  for (const id of [...busOrder].reverse()) {
    const bus = /** @type {import('./buses').Bus} */ (byId.get(id));
    const toSpeakers = bus.output === null && !bus.muted && !soloedOut(bus);
    if (toSpeakers || routes(bus).some(to => heard.has(to))) heard.add(id);
  }

  /** @type {Record<string, BusMix>} */
  const buses = {};
  for (const bus of list) {
    buses[bus.id] = busMix(bus, {
      muted: bus.muted,
      fed: fed.has(bus.id),
      heard: heard.has(bus.id)
    });
  }

  return {
    version: 1,
    edgeFade: project.edgeFades === false ? 0 : EDGE_FADE,
    sources,
    clips,
    buses,
    busOrder
  };
}
