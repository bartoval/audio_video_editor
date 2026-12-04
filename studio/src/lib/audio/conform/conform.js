// @ts-check

import { decodeSource, UndecodableError } from './decodeSource';

/**
 * An audio conformed to the project's rate (ADR 016, section 2): decoded at its own rate
 * (decodeSource), resampled by our resampler, handed on in pieces, interleaved float32, every
 * channel kept. When decodeSource leaves a file to the browser, what was handed on is discarded
 * and the browser's decoding (decodeAudioData, the whole file in memory) is conformed instead.
 */

/** The resampler takes at most this many channels in a stream: more take several streams */
const STREAM_CHANNELS = 8;

/**
 * @typedef {Object} Conformed
 * @property {number} sourceRate - the file's own rate
 * @property {number} channels
 * @property {number} sourceFrames - at the file's own rate
 * @property {number} frames - at the project's rate
 * @property {string} codec
 * @property {'source' | 'fallback'} decoder - ours, or the browser's
 * @property {string} [reason] - why the browser decoded it
 */

/**
 * @param {Object} options
 * @param {Blob} options.file
 * @param {{ open: (options: { from: number, to: number, channels: number }) => import('../resampler/resampler').ResampleStream }} options.resampler
 * @param {number} options.rate - the project's
 * @param {(sampleRate: number | null) => Promise<{ sampleRate: number, channels: Float32Array[] }>} options.decodeFallback
 *   - the browser's decodeAudioData, at the file's rate when known
 * @param {(interleaved: Float32Array, channels: number) => (void | Promise<void>)} options.write
 * @param {() => (void | Promise<void>)} options.discard - forget what `write` was given
 * @returns {Promise<Conformed>}
 */
export async function conform({ file, resampler, rate, decodeFallback, write, discard }) {
  /** @type {ReturnType<typeof streams> | null} */
  let resampling = null;
  let written = 0;
  let sourceFrames = 0;
  const begin = (/** @type {{ sampleRate: number, channels: number }} */ info) => {
    resampling = streams(resampler, info.sampleRate, rate, info.channels);
  };
  const give = async (/** @type {Float32Array} */ interleaved, /** @type {number} */ channels) => {
    if (!interleaved.length) return;
    written += interleaved.length / channels;
    await write(interleaved, channels);
  };
  const push = async (/** @type {Float32Array[]} */ planes) => {
    sourceFrames += planes[0].length;
    await give(
      /** @type {NonNullable<typeof resampling>} */ (resampling).push(planes),
      planes.length
    );
  };
  const end = async (/** @type {number} */ channels) => {
    await give(/** @type {NonNullable<typeof resampling>} */ (resampling).finish(), channels);
    resampling?.close();
    resampling = null;
  };

  try {
    const info = await decodeSource(file, push, begin);
    await end(info.channels);
    return {
      sourceRate: info.sampleRate,
      channels: info.channels,
      sourceFrames,
      frames: written,
      codec: info.codec,
      decoder: 'source'
    };
  } catch (error) {
    resampling?.close();
    resampling = null;
    if (!(error instanceof UndecodableError)) throw error;
    if (written) await discard();
    written = 0;
    sourceFrames = 0;

    const decoded = await decodeFallback(error.sampleRate);
    begin({ sampleRate: decoded.sampleRate, channels: decoded.channels.length });
    await push(decoded.channels);
    await end(decoded.channels.length);
    return {
      sourceRate: decoded.sampleRate,
      channels: decoded.channels.length,
      sourceFrames,
      frames: written,
      codec: 'decodeAudioData',
      decoder: 'fallback',
      reason: error.message
    };
  }
}

/**
 * Resampling of any number of channels: a stream per eight, their outputs interleaved together
 * @param {{ open: (options: { from: number, to: number, channels: number }) => import('../resampler/resampler').ResampleStream }} resampler
 * @param {number} from
 * @param {number} to
 * @param {number} channels
 */
function streams(resampler, from, to, channels) {
  const groups = Array.from({ length: Math.ceil(channels / STREAM_CHANNELS) }, (_, group) => {
    const first = group * STREAM_CHANNELS;
    const count = Math.min(STREAM_CHANNELS, channels - first);
    return { first, count, stream: resampler.open({ from, to, channels: count }) };
  });
  /** @param {Float32Array[]} outputs - one per group, interleaved within it */
  const weave = outputs => {
    if (groups.length === 1) return outputs[0];
    const frames = outputs[0].length / groups[0].count;
    const out = new Float32Array(frames * channels);
    groups.forEach(({ first, count }, group) => {
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < count; c++)
          out[i * channels + first + c] = outputs[group][i * count + c];
      }
    });
    return out;
  };
  return {
    /** @param {Float32Array[]} planes */
    push: planes =>
      weave(
        groups.map(({ first, count, stream }) => stream.push(planes.slice(first, first + count)))
      ),
    finish: () => weave(groups.map(({ stream }) => stream.finish())),
    close: () => groups.forEach(({ stream }) => stream.close())
  };
}
