/**
 * A mixer in plain sample math (ADR 015, section 5): what the engine's render must be, written
 * from the definitions and not from Web Audio. For clips without stretch, pitch or EQ.
 *
 * - The clip's audio is its region of the file, from sample floor(start × rate).
 * - It starts at `clip.start`, between two samples if it falls there: a sample of the output
 *   reads the audio at its own time minus the start, interpolated linearly.
 * - Its gain is the clip's gain times its fades: the points of `fadesToVolumeData`, joined by
 *   straight lines, held after the last.
 * - Pan is equal-power, as a StereoPannerNode defines it, for one or two channels.
 */
import { fadesToVolumeData } from '../../src/project/fades';

/** The audio at a fractional position, linearly interpolated; silence outside it */
const sampleAt = (data, position) => {
  const index = Math.floor(position);
  if (index < 0 || index >= data.length) return 0;
  const next = index + 1 < data.length ? data[index + 1] : 0;
  return data[index] + (next - data[index]) * (position - index);
};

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
  const length = Math.ceil((to - from) * sampleRate);
  const out = [new Float64Array(length), new Float64Array(length)];

  for (const clip of Object.values(project.clips)) {
    if (clip.muted) continue;

    const file = library[clip.audioId];
    const first = Math.floor(clip.source.start * file.sampleRate);
    const last = Math.min(Math.floor(clip.source.end * file.sampleRate), file.length);
    const channels = Array.from({ length: file.numberOfChannels }, (_, channel) =>
      file.getChannelData(channel).subarray(first, last)
    );
    const duration = (clip.source.end - clip.source.start) * clip.stretch;
    const curves = fadesToVolumeData(clip, duration);

    for (let frame = 0; frame < length; frame++) {
      const time = from + frame / sampleRate - clip.start;
      if (time < 0) continue;
      const position = time * file.sampleRate;
      if (position >= channels[0].length) break;

      const gain = clip.gain * envelope(curves, time);
      const left = sampleAt(channels[0], position) * gain;
      const right = channels.length > 1 ? sampleAt(channels[1], position) * gain : left;
      const [l, r] = panFrame(left, right, channels.length, clip.pan);
      out[0][frame] += l;
      out[1][frame] += r;
    }
  }

  return [Float32Array.from(out[0]), Float32Array.from(out[1])];
}
