/**
 * Audio engine benchmark page (ADR 015): synthetic projects of N sources × 4 stems, every clip
 * with a 4-band EQ, played and exported through the app's engine, native or the WASM mixer
 * (ADR 016). Driven by run-audio-bench.mjs, which calls `loadBench`, `playBench` and
 * `exportBench` on a fresh page.
 *
 * The native engine decodes every source into memory. The mixer reads conformed files from OPFS
 * through its rings: the page writes them first (float32 at the project's rate), at most
 * MAX_FILES distinct ones, shared by the clips beyond that, so that a large run does not need
 * tens of GB of disk.
 */
import { createEngine, decode, PROJECT_RATE } from '../../src/lib/audio/engine';
import { audioContext } from '../../src/lib/audio/engine/context';
import BufferCache from '../../src/lib/audio/BufferCache';
import { mix } from '../../src/project/mix';
import { createClip, createProject } from '../../src/project';
import { createEq } from '../../src/project/eq';

const STEMS = ['drums', 'bass', 'other', 'vocals'];
/** The most distinct conformed files written for a mixer run (92 MB each at 4 minutes) */
const MAX_FILES = 20;
const UUID = 'audio-bench';

/** A stem's sound: simple synthesis, different for each, never silent */
const VOICES = {
  drums: (t, noise) => (t % 0.5 < 0.05 ? noise * 0.8 : noise * 0.05),
  bass: t => 0.5 * Math.sin(2 * Math.PI * 55 * t),
  other: t => 0.2 * (Math.sin(2 * Math.PI * 220 * t) + Math.sin(2 * Math.PI * 277 * t)),
  vocals: t => 0.3 * Math.sin(2 * Math.PI * (440 + 6 * Math.sin(2 * Math.PI * 5 * t)) * t)
};

/**
 * A stem as a conformed file in OPFS (audio/<project>/<id>/conformed), written a minute at a
 * time: stereo float32 at the project rate; its frames
 * @param {string} id
 * @param {string} stem
 * @param {number} seconds
 */
async function writeConformed(id, stem, seconds) {
  const root = await navigator.storage.getDirectory();
  const audio = await root.getDirectoryHandle('audio', { create: true });
  const project = await audio.getDirectoryHandle(UUID, { create: true });
  const folder = await project.getDirectoryHandle(id, { create: true });
  const writable = await (
    await folder.getFileHandle('conformed', { create: true })
  ).createWritable();
  const voice = VOICES[stem];
  const frames = seconds * PROJECT_RATE;
  const piece = 60 * PROJECT_RATE;
  let seed = 1;
  for (let start = 0; start < frames; start += piece) {
    const count = Math.min(piece, frames - start);
    const samples = new Float32Array(count * 2);
    for (let i = 0; i < count; i++) {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      const value = Math.max(
        -1,
        Math.min(1, voice((start + i) / PROJECT_RATE, seed / 2 ** 31 - 1))
      );
      samples[i * 2] = value;
      samples[i * 2 + 1] = value;
    }
    await writable.write(samples);
  }
  await writable.close();
  return frames;
}

/**
 * A stereo 16-bit WAV of one stem, `seconds` long at the project rate
 * @param {string} stem
 * @param {number} seconds
 */
function stemWav(stem, seconds) {
  const frames = seconds * PROJECT_RATE;
  const bytes = new ArrayBuffer(44 + frames * 4);
  const view = new DataView(bytes);
  const text = (/** @type {number} */ at, /** @type {string} */ value) =>
    [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * 4, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 2, true);
  view.setUint32(24, PROJECT_RATE, true);
  view.setUint32(28, PROJECT_RATE * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, frames * 4, true);

  const samples = new Int16Array(bytes, 44);
  const voice = VOICES[stem];
  let seed = 1;
  for (let frame = 0; frame < frames; frame++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const value = Math.max(-1, Math.min(1, voice(frame / PROJECT_RATE, seed / 2 ** 31 - 1)));
    samples[frame * 2] = value * 0x7fff;
    samples[frame * 2 + 1] = value * 0x7fff;
  }

  return new Blob([bytes], { type: 'audio/wav' });
}

/**
 * The EQ of every clip, unless a run has none: four bands with real gain, as a mix has them, so
 * that dropping flat bands cannot remove them
 */
const EQ = {
  ...createEq(),
  bands: [
    { type: 'lowshelf', frequency: 80, gain: -2, q: 0.71, on: true },
    { type: 'peaking', frequency: 120, gain: -3, q: 1.4, on: true },
    { type: 'peaking', frequency: 3000, gain: 2, q: 1, on: true },
    { type: 'highshelf', frequency: 10000, gain: 1.5, q: 0.71, on: true }
  ]
};

/** Clips with the EQ above, or without any */
let withEq = true;

/**
 * A project of clips, each over a whole source of `seconds`: [audio id, timeline start]
 * @param {Array<[string, number]>} placed
 * @param {number} seconds
 */
function projectOf(placed, seconds) {
  const clips = {};
  const rows = [];

  placed.forEach(([audioId, start], index) => {
    const id = `clip-${index}`;
    rows.push({ id });
    clips[id] = createClip({
      id,
      rowId: id,
      audioId,
      start,
      source: { start: 0, end: seconds },
      gain: 0.1,
      eq: withEq ? EQ : null
    });
  });

  return { ...createProject(), rows, clips };
}

/**
 * The worst case: `sources` × 4 stems, every clip playing from 0 to the end
 * @param {number} sources
 * @param {number} seconds
 */
const allAtOnce = (sources, seconds) =>
  projectOf(
    Array.from({ length: sources }, (_, source) =>
      STEMS.map(stem => /** @type {[string, number]} */ ([`${source}:${stem}`, 0]))
    ).flat(),
    seconds
  );

/**
 * A realistic arrangement: `sources` one after the other, each starting `seconds / overlap`
 * after the previous one, so at most `overlap` play at once
 * @param {number} sources
 * @param {number} seconds
 * @param {number} overlap
 */
const spread = (sources, seconds, overlap) =>
  projectOf(
    Array.from({ length: sources }, (_, source) => [
      `${source}:${STEMS[source % STEMS.length]}`,
      (source * seconds) / overlap
    ]),
    seconds
  );

/** Resolves when every clip of the engine is ready (or failed), with the failures */
const allReady = (engine, ids) =>
  new Promise(resolve => {
    const check = status => {
      const states = ids.map(id => status.clips[id]?.state);
      if (states.every(state => state === 'ready' || state === 'error')) {
        unsubscribe();
        resolve(states.filter(state => state === 'error').length);
      }
    };
    const unsubscribe = engine.status.subscribe(check);
    check(engine.status.get());
  });

/** Everything that reaches the speakers also reaches the probe */
function installProbe(context, probe) {
  const connect = AudioNode.prototype.connect;
  AudioNode.prototype.connect = function (target, ...rest) {
    const result = connect.call(this, target, ...rest);
    if (target === context.destination && this !== probe) connect.call(this, probe);
    return result;
  };
}

/** JavaScript and DOM memory, if the browser measures it (the page is cross-origin isolated) */
async function pageMemory() {
  const measure = performance.measureUserAgentSpecificMemory;
  if (!measure || !crossOriginIsolated) return null;
  const timeout = new Promise(resolve => setTimeout(() => resolve(null), 60000));
  const result = await Promise.race([measure.call(performance), timeout]);
  return result ? result.bytes : null;
}

/** The engine, project and probe of the run in progress */
let run = null;

/**
 * The mixer's loader: each clip's audio is one of the conformed files written for the run
 * @param {object} project
 * @param {number} seconds
 */
async function conformedLoader(project, seconds) {
  /** @type {Map<string, { uuid: string, id: string, channels: number, frames: number }>} */
  const files = new Map();
  const ids = [...new Set(Object.values(project.clips).map(clip => clip.audioId))];
  for (const [index, audioId] of ids.entries()) {
    const stem = audioId.split(':')[1];
    // Past MAX_FILES the clips share the files of the first ones, stem by stem
    const fileId = `${index % MAX_FILES}-${stem}`;
    if (index < MAX_FILES) {
      const frames = await writeConformed(fileId, stem, seconds);
      files.set(fileId, { uuid: UUID, id: fileId, channels: 2, frames });
    }
    files.set(audioId, /** @type {any} */ (files.get(fileId) ?? files.get(`${index % 4}-${stem}`)));
  }
  return { loadFromCache: async () => null, describe: async id => files.get(id) ?? null };
}

/**
 * Load: every clip read and decoded (native), or found among the conformed files (mixer)
 * @param {{ profile: 'worst' | 'spread' | 'hour', sources: number, seconds: number, overlap?: number, eq?: boolean, engine?: 'native' | 'mixer' }} options
 */
window.loadBench = async ({
  profile,
  sources,
  seconds,
  overlap = 8,
  eq = true,
  engine: kind = 'native'
}) => {
  withEq = eq;
  // Before the engine: the mixer connects to the speakers as soon as it starts
  const context = audioContext();
  await context.audioWorklet.addModule(new URL('./probe-worklet.js', import.meta.url));
  const probe = new AudioWorkletNode(context, 'bench-probe');
  const silent = context.createGain();
  silent.gain.value = 0;
  probe.connect(silent).connect(context.destination);
  installProbe(context, probe);

  const project =
    profile === 'spread'
      ? spread(sources, seconds, overlap)
      : profile === 'hour'
        ? projectOf([['0:other', 0]], seconds)
        : allAtOnce(sources, seconds);
  const length = Math.max(
    ...Object.values(project.clips).map(clip => clip.start + clip.source.end)
  );
  let loader;
  if (kind === 'mixer') {
    loader = await conformedLoader(project, seconds);
  } else {
    const wavs = Object.fromEntries(STEMS.map(stem => [stem, stemWav(stem, seconds)]));
    // Every source decodes its own copy, as distinct library files would
    loader = { loadFromCache: async id => decode(wavs[id.split(':')[1]]) };
  }
  const engine = createEngine({ loader, native: kind === 'native' });
  run = { engine, project, length, probe };

  const start = performance.now();
  engine.setMix(mix(project));
  const failedClips = await allReady(engine, Object.keys(project.clips));

  return {
    engine: kind,
    profile,
    eq,
    sources,
    clips: Object.keys(project.clips).length,
    length,
    failedClips,
    loadMs: performance.now() - start,
    decodedBytes: BufferCache.totalBytes,
    jsMemoryBytes: await pageMemory()
  };
};

/** The mixer's rings now: how many, their memory, the frames starved; null for the native engine */
window.ringsBench = () => run.engine.ringStatus?.() ?? null;

/** Play: the time to the first sound, then how the audio clock keeps up for playSeconds */
window.playBench = async ({ playSeconds, from = 0 }) => {
  const { engine, probe } = run;
  const context = audioContext();

  const ticks = [];
  // The probe runs from the load on: only the seconds of this play count
  const playWall = Date.now();
  const firstSound = new Promise(resolve => {
    probe.port.onmessage = ({ data }) => {
      if ('firstSound' in data) resolve(data.firstSound);
      else if (data.wall >= playWall) ticks.push(data);
    };
  });

  const start = performance.now();
  engine.play(from);
  const heardAt = await firstSound;
  const stamp = context.getOutputTimestamp();
  const firstSoundMs =
    (stamp.performanceTime ?? 0) + (heardAt - (stamp.contextTime ?? 0)) * 1000 - start;

  await new Promise(resolve => setTimeout(resolve, playSeconds * 1000));
  engine.pause(0);

  // Each second of audio against the wall clock: a second that took over 1.05 s ran late
  const seconds = ticks.slice(1).map((tick, index) => ({
    audio: (tick.frame - ticks[index].frame) / context.sampleRate,
    wall: (tick.wall - ticks[index].wall) / 1000
  }));
  const audio = seconds.reduce((sum, second) => sum + second.audio, 0);
  const wall = seconds.reduce((sum, second) => sum + second.wall, 0);

  return {
    firstSoundMs,
    lateSeconds: seconds.filter(second => second.wall > second.audio * 1.05).length,
    measuredSeconds: seconds.length,
    behindMs: (wall - audio) * 1000
  };
};

/** Export: the whole project, offline, its pieces taken as the export's writer takes them */
window.exportBench = async () => {
  const { engine, project, length } = run;
  const start = performance.now();
  let frames = 0;
  for await (const [left] of engine.renderPieces(mix(project), { end: length })) {
    frames += left.length;
  }

  return { exportMs: performance.now() - start, exportFrames: frames };
};
