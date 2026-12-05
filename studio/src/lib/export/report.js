// @ts-check

/**
 * What an export says of each file (ADR 022): its loudness, peaks and length, against its preset,
 * and why it is out of spec. Nothing is fixed silently.
 *
 * @typedef {import('./presets').Preset} Preset
 * @typedef {import('./presets').ExportFormat} ExportFormat
 * @typedef {import('../audio/mixer/loudness').Loudness} Loudness
 *
 * Too loud or too quiet for the preset's target; a true peak over its most; samples over full
 * scale, held at it in a PCM file
 * @typedef {'too-loud' | 'too-quiet' | 'true-peak-over' | 'clipped'} OutOfSpec
 *
 * @typedef {Object} FileReport
 * @property {string} filename
 * @property {string} name - what it is: the mix's name or a stem's
 * @property {ExportFormat} format
 * @property {number} frames - at the file's rate
 * @property {number} seconds
 * @property {number} integrated - LUFS
 * @property {number | null} range - LU, loudness range; null under 3 s
 * @property {number} truePeak - dBTP
 * @property {number} measuredAt - the rate integrated loudness, range and true peak were
 *   measured at: the render's (the meter is defined at 48 kHz), the file's or not
 * @property {number} samplePeak - dBFS, of the samples written (after resampling and dither)
 * @property {number} clipped - samples over full scale
 * @property {boolean} inSpec
 * @property {OutOfSpec[]} outOfSpec - why not
 */

/** As shown, to a tenth: a reading shown as the target is the target */
const shown = (/** @type {number} */ value) => Math.round(value * 10) / 10;

/**
 * A file's report. A stem is held to the preset's true peak and full scale, not to its loudness
 * target, which is the mix's.
 * @param {{ filename: string, name: string, format: ExportFormat, frames: number,
 *   loudness: Loudness, measuredAt: number, peak: number, clipped: number, preset: Preset,
 *   stem: boolean }} file - peak: the largest sample written, as a share of full scale
 * @returns {FileReport}
 */
export function reportOf({
  filename,
  name,
  format,
  frames,
  loudness,
  measuredAt,
  peak,
  clipped,
  preset,
  stem
}) {
  const { integrated, range, truePeak } = loudness;
  /** @type {OutOfSpec[]} */
  const outOfSpec = [];
  if (preset.loudness && !stem) {
    const { target, tolerance } = preset.loudness;
    if (shown(integrated) > target + tolerance) outOfSpec.push('too-loud');
    else if (!(shown(integrated) >= target - tolerance)) outOfSpec.push('too-quiet');
  }
  if (preset.truePeak !== null && shown(truePeak) > preset.truePeak) {
    outOfSpec.push('true-peak-over');
  }
  if (clipped > 0) outOfSpec.push('clipped');

  return {
    filename,
    name,
    format,
    frames,
    seconds: frames / format.sampleRate,
    integrated,
    range,
    truePeak,
    measuredAt,
    samplePeak: peak > 0 ? 20 * Math.log10(peak) : -Infinity,
    clipped,
    inSpec: outOfSpec.length === 0,
    outOfSpec
  };
}
