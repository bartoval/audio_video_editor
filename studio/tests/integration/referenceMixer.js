/**
 * A mixer in plain sample math (ADR 015, section 5; ADR 016, section 5): what the engine's render
 * must be, written from the definitions and not from Web Audio. For clips without stretch, pitch
 * or EQ.
 *
 * - Times become frames once, to the nearest: frame = round(seconds × rate).
 * - The clip's audio is its region of the file, from frame round(start × rate) to
 *   round(end × rate); it starts at frame round(clip.start × rate).
 * - Its gain is the clip's gain times its fades, each from its formula (`fadeGain`) at every
 *   frame; with the project's edge fades (`withEdgeFades`, 4 ms) unless it turns them off.
 * - Pan is equal-power, as a StereoPannerNode defines it, for one or two channels.
 * - Played from inside the timeline (from past frame 0), the whole mix fades in linearly over its
 *   first 4 ms.
 */
import { fadeGain, fitFades, withEdgeFades } from '../../src/project/fades';
import { EDGE_FADE } from '../../src/project/mix';

const toFrames = (seconds, sampleRate) => Math.round(seconds * sampleRate);

/**
 * A clip's fades as the mix plays them: seconds into the clip → gain, and whether a fade is
 * under way there
 */
const clipFades = (project, clip) => {
  const duration = (clip.source.end - clip.source.start) * clip.stretch;
  const edge = project.edgeFades === false ? 0 : EDGE_FADE;
  const fades = fitFades(withEdgeFades(clip, duration, edge), duration);
  const outStart = duration - fades.fadeOut;
  return {
    gain: time => {
      if (time < fades.fadeIn) return fadeGain(fades.fadeInCurve, time / fades.fadeIn);
      if (fades.fadeOut > 0 && time >= outStart)
        return fadeGain(fades.fadeOutCurve, 1 - (time - outStart) / fades.fadeOut);
      return 1;
    },
    fading: time => time < fades.fadeIn || (fades.fadeOut > 0 && time >= outStart)
  };
};

/** Equal-power pan of one frame: [left, right] */
const panFrame = (left, right, channels, pan) => {
  if (channels === 1) {
    const x = ((pan + 1) / 2) * (Math.PI / 2);
    return [left * Math.cos(x), left * Math.sin(x)];
  }
  if (pan <= 0) {
    const x = (pan + 1) * (Math.PI / 2);
    return [left + right * Math.cos(x), right * Math.sin(x)];
  }
  const x = pan * (Math.PI / 2);
  return [left * Math.cos(x), right + left * Math.sin(x)];
};

/**
 * One clip from `fromFrame` for `length` frames, after its gain, fades and pan, into `out` (added)
 * @param {import('../../src/project/model').Project} project
 * @param {import('../../src/project/model').Clip} clip
 * @param {Record<string, AudioBuffer>} library
 * @param {{ fromFrame: number, length: number, sampleRate: number }} range
 * @param {[Float64Array, Float64Array]} out
 */
export function addClip(project, clip, library, { fromFrame, length, sampleRate }, out) {
  const file = library[clip.audioId];
  const first = toFrames(clip.source.start, file.sampleRate);
  const last = Math.min(toFrames(clip.source.end, file.sampleRate), file.length);
  const channels = Array.from({ length: file.numberOfChannels }, (_, channel) =>
    file.getChannelData(channel).subarray(first, last)
  );
  const fades = clipFades(project, clip);
  const startFrame = toFrames(clip.start, sampleRate);

  for (let frame = 0; frame < length; frame++) {
    const position = fromFrame + frame - startFrame;
    if (position < 0) continue;
    if (position >= channels[0].length) break;

    const gain = clip.gain * fades.gain(position / sampleRate);
    const left = channels[0][position] * gain;
    const right = channels.length > 1 ? channels[1][position] * gain : left;
    const [l, r] = panFrame(left, right, channels.length, clip.pan);
    out[0][frame] += l;
    out[1][frame] += r;
  }
}

/**
 * The stereo mix of a project's clips from `from` to `to`, seconds of the timeline
 * @param {import('../../src/project/model').Project} project
 * @param {Record<string, AudioBuffer>} library
 * @param {{ from?: number, to: number, sampleRate: number }} range
 * @returns {[Float32Array, Float32Array]}
 */
export function referenceMix(project, library, { from = 0, to, sampleRate }) {
  const fromFrame = toFrames(from, sampleRate);
  const length = toFrames(to, sampleRate) - fromFrame;
  /** @type {[Float64Array, Float64Array]} */
  const out = [new Float64Array(length), new Float64Array(length)];

  for (const clip of Object.values(project.clips)) {
    if (!clip.muted) addClip(project, clip, library, { fromFrame, length, sampleRate }, out);
  }

  if (fromFrame > 0) {
    const declick = Math.round(0.004 * sampleRate);
    for (let frame = 0; frame < Math.min(declick, length); frame++) {
      out[0][frame] *= frame / declick;
      out[1][frame] *= frame / declick;
    }
  }

  return [Float32Array.from(out[0]), Float32Array.from(out[1])];
}

/**
 * The frames from `from` to `to` where a fade of a sounding clip is under way, or the mix fades
 * in because it starts inside the timeline: 1 there, 0 elsewhere
 * @param {import('../../src/project/model').Project} project
 * @param {Record<string, AudioBuffer>} library
 * @param {{ from?: number, to: number, sampleRate: number }} range
 */
export function fadeFrames(project, library, { from = 0, to, sampleRate }) {
  const fromFrame = toFrames(from, sampleRate);
  const length = toFrames(to, sampleRate) - fromFrame;
  const fading = new Uint8Array(length);

  for (const clip of Object.values(project.clips)) {
    if (clip.muted) continue;
    const file = library[clip.audioId];
    const frames =
      Math.min(toFrames(clip.source.end, file.sampleRate), file.length) -
      toFrames(clip.source.start, file.sampleRate);
    const fades = clipFades(project, clip);
    const startFrame = toFrames(clip.start, sampleRate);
    for (let frame = 0; frame < length; frame++) {
      const position = fromFrame + frame - startFrame;
      if (position < 0) continue;
      if (position >= frames) break;
      if (fades.fading(position / sampleRate)) fading[frame] = 1;
    }
  }

  if (fromFrame > 0) fading.fill(1, 0, Math.min(Math.round(0.004 * sampleRate), length));
  return fading;
}

/**
 * Cookbook coefficients of one EQ section (lib/audio/eq.js's bandSections), as the module
 * computes them: [b0, b1, b2, a0, a1, a2], divided by a0
 * @param {{ type: string, frequency: number, gain: number, q: number }} section
 * @param {number} sampleRate
 */
export function sectionCoefficients({ type, frequency, gain, q }, sampleRate) {
  const w0 = (2 * Math.PI * Math.min(frequency, sampleRate / 2)) / sampleRate;
  const [c, s, A] = [Math.cos(w0), Math.sin(w0), 10 ** (gain / 40)];
  const alpha = s / (2 * q);
  let k;
  if (type === 'lowpass' || type === 'highpass') {
    const b = type === 'lowpass' ? (1 - c) / 2 : (1 + c) / 2;
    k = [b, type === 'lowpass' ? 1 - c : -(1 + c), b, 1 + alpha, -2 * c, 1 - alpha];
  } else {
    k = [1 + alpha * A, -2 * c, 1 - alpha * A, 1 + alpha / A, -2 * c, 1 - alpha / A];
  }
  return k.map(value => value / k[3]);
}

/**
 * A channel through an EQ's sections in order (peaks, shelves and cuts), transposed direct form II
 * @param {Float64Array} channel - filtered in place
 * @param {Array<{ type: string, frequency: number, gain: number, q: number }>} sections
 * @param {number} sampleRate
 */
export function referenceEq(channel, sections, sampleRate) {
  for (const [b0, b1, b2, , a1, a2] of sections.map(s => sectionCoefficients(s, sampleRate))) {
    let s1 = 0;
    let s2 = 0;
    for (let n = 0; n < channel.length; n++) {
      const x = channel[n];
      const y = b0 * x + s1;
      s1 = b1 * x - a1 * y + s2;
      s2 = b2 * x - a2 * y;
      channel[n] = y;
    }
  }
  return channel;
}
