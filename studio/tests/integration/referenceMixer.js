/**
 * A mixer in plain sample math (ADR 015, section 5): what the engine's render must be, written
 * from the definitions and not from Web Audio. For clips without stretch, pitch or EQ.
 *
 * - Times become frames once, to the nearest: frame = round(seconds × rate).
 * - The clip's audio is its region of the file, from frame round(start × rate) to
 *   round(end × rate); it starts at frame round(clip.start × rate).
 * - Its gain is the clip's gain times its fades: the points of `fadesToVolumeData`, joined by
 *   straight lines, held after the last; with the project's edge fades (`withEdgeFades`, 4 ms)
 *   unless it turns them off.
 * - Pan is equal-power, as a StereoPannerNode defines it, for one or two channels.
 * - Played from inside the timeline (from past frame 0), the whole mix fades in linearly over its
 *   first 4 ms.
 */
import { fadesToVolumeData, withEdgeFades } from '../../src/project/fades';
import { EDGE_FADE } from '../../src/project/mix';

const toFrames = (seconds, sampleRate) => Math.round(seconds * sampleRate);

/** The fades' gain at a time of the clip, seconds from its start */
const envelope = (curves, time) => {
  let gain = 1;
  for (const { startTime, durationTime, data } of curves) {
    const { values } = data;
    if (time < startTime) break;
    if (time >= startTime + durationTime) {
      gain = values[values.length - 1];
      continue;
    }
    const position = ((time - startTime) / durationTime) * (values.length - 1);
    const index = Math.floor(position);
    gain = values[index] + (values[index + 1] - values[index]) * (position - index);
    break;
  }
  return gain;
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
 * The stereo mix of a project's clips from `from` to `to`, seconds of the timeline
 * @param {import('../../src/project/model').Project} project
 * @param {Record<string, AudioBuffer>} library
 * @param {{ from?: number, to: number, sampleRate: number }} range
 * @returns {[Float32Array, Float32Array]}
 */
export function referenceMix(project, library, { from = 0, to, sampleRate }) {
  const fromFrame = toFrames(from, sampleRate);
  const length = toFrames(to, sampleRate) - fromFrame;
  const out = [new Float64Array(length), new Float64Array(length)];

  for (const clip of Object.values(project.clips)) {
    if (clip.muted) continue;

    const file = library[clip.audioId];
    const first = toFrames(clip.source.start, file.sampleRate);
    const last = Math.min(toFrames(clip.source.end, file.sampleRate), file.length);
    const channels = Array.from({ length: file.numberOfChannels }, (_, channel) =>
      file.getChannelData(channel).subarray(first, last)
    );
    const duration = (clip.source.end - clip.source.start) * clip.stretch;
    const edge = project.edgeFades === false ? 0 : EDGE_FADE;
    const curves = fadesToVolumeData(withEdgeFades(clip, duration, edge), duration);

    const startFrame = toFrames(clip.start, sampleRate);

    for (let frame = 0; frame < length; frame++) {
      const position = fromFrame + frame - startFrame;
      if (position < 0) continue;
      if (position >= channels[0].length) break;

      const gain = clip.gain * envelope(curves, position / sampleRate);
      const left = channels[0][position] * gain;
      const right = channels.length > 1 ? channels[1][position] * gain : left;
      const [l, r] = panFrame(left, right, channels.length, clip.pan);
      out[0][frame] += l;
      out[1][frame] += r;
    }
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
