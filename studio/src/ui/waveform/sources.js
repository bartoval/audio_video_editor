// @ts-check
import { peaksToColumns } from '../../lib/audio/peaks';

/** @typedef {import('./Waveform').WaveformSource} WaveformSource */

/**
 * Stored peaks of a file: cheap at any width, coarse below one bucket per pixel.
 * @param {import('../../lib/audio/peaks').Peaks} peaks
 * @returns {WaveformSource}
 */
export const peaksSource = peaks => ({
  duration: peaks.length / peaks.sampleRate,
  read: range => peaksToColumns(peaks, range)
});
