// @ts-check
/**
 * Stem separation of a whole track, chunk by chunk, the way steammeros' separator.cpp runs
 * SCNet: normalize by the mono downmix, cut into overlapping chunks, run the model on each
 * chunk's spectrum, blend the chunks with triangular weights, undo the normalization.
 * The model itself is a callback, so this module knows nothing about the GPU.
 */
import { createResampler, resamplingPractical } from './resample';
import { BINS, HOP, FFT_SIZE, frameCount, istftPair, stftPair } from './spectrogram';

export const SAMPLE_RATE = 44100;
export const STEMS = ['drums', 'bass', 'other', 'vocals'];
const SIGNALS = STEMS.length * 2;

/**
 * @callback RunChunk
 * @param {Float32Array} spectrum [1, 4, BINS, frames]: left re, left im, right re, right im
 * @param {number} frames
 * @returns {Promise<Float32Array>} [1, 16, BINS, frames]: 4 * stem + 2 * channel + re/im
 */

/**
 * SCNet.forward()'s padding: up to a multiple of the hop, with an odd frame count before
 * centering (it always adds something, as the original does).
 * @param {number} samples
 */
function modelPadding(samples) {
  let padding = HOP - (samples % HOP);
  if (((samples + padding) / HOP) % 2 === 0) padding += HOP;
  return padding;
}

/**
 * Where the chunks start: every `stride` samples. The last one either reaches past the track's
 * end (shorter, as steammeros) or, with `alignLast`, is moved back to end at the track's end.
 * @param {number} samples
 * @param {number} segment
 * @param {number} stride
 * @param {boolean} alignLast
 */
export function chunkOffsets(samples, segment, stride, alignLast) {
  const offsets = [];
  if (!alignLast) {
    for (let offset = 0; offset < samples; offset += stride) offsets.push(offset);
    return offsets;
  }
  for (let offset = 0; offset + segment < samples; offset += stride) offsets.push(offset);
  offsets.push(Math.max(0, samples - segment));
  return offsets;
}

/** Samples a chunk of `length` is padded to before its STFT. @param {number} length */
export const paddedLength = length =>
  Math.max(length + modelPadding(length), FFT_SIZE + modelPadding(FFT_SIZE));

/**
 * @typedef {{ start: number, stems: Float32Array[][] }} Output a final stretch of the stems from
 *   sample `start`: per stem, one array per input channel
 */

/**
 * Separates a track. The stems come out in order, a stretch at a time, as soon as every chunk
 * covering a stretch has been run: memory stays at about one chunk whatever the track's length.
 * @param {Float32Array[]} channels one or two channels of `samples` each, at 44.1 kHz
 * @param {RunChunk} runChunk
 * @param {{ onOutput: (output: Output) => void | Promise<void>, segmentSeconds?: number,
 *   overlap?: number, alignLast?: boolean, onProgress?: (done: number, total: number) => void,
 *   signal?: AbortSignal }} options
 *   defaults: steammeros' 20 s chunks with 50% overlap, the last one shorter. With `alignLast`
 *   the last chunk ends at the end of the track instead, so every chunk has the same length
 *   (one compiled plan for the whole track) unless the track is shorter than a chunk
 */
export async function separate(
  channels,
  runChunk,
  { onOutput, segmentSeconds = 20, overlap = 0.5, alignLast = false, onProgress, signal }
) {
  const samples = channels[0].length;
  const [left, right = left] = channels; // mono runs as stereo, then is downmixed
  const segment = Math.round(segmentSeconds * SAMPLE_RATE);
  const stride = Math.round(segment * (1 - overlap));

  // Normalization by the mono downmix over the whole track (unbiased std; silence keeps 1)
  let sum = 0;
  for (let index = 0; index < samples; index++) sum += 0.5 * (left[index] + right[index]);
  const mean = sum / samples;
  let squares = 0;
  for (let index = 0; index < samples; index++) {
    const deviation = 0.5 * (left[index] + right[index]) - mean;
    squares += deviation * deviation;
  }
  const deviation = (samples > 1 && Math.sqrt(squares / (samples - 1))) || 1;

  // Triangular weights over a whole segment: rising 1..N/2, falling N/2..1, peak 1
  const weights = new Float32Array(segment);
  for (let index = 0; index < segment; index++) {
    weights[index] = (index < segment / 2 ? index + 1 : segment - index) / (segment / 2);
  }
  // Running sums over a window of one segment from `windowStart`: chunks start in order, so all
  // a chunk adds lies within one segment of its own start
  const sums = Array.from({ length: SIGNALS }, () => new Float32Array(segment));
  const weightSums = new Float32Array(segment);
  let windowStart = 0;

  /** Emits [windowStart, end): no later chunk adds to it. Then slides the window to `end`. */
  const emit = async (/** @type {number} */ end) => {
    const length = end - windowStart;
    if (length <= 0) return;
    const restored = sums.map(signal =>
      Float32Array.from(
        signal.subarray(0, length),
        (value, index) => (value / weightSums[index]) * deviation + mean
      )
    );
    const stems = STEMS.map((_, stem) => {
      const [first, second] = [restored[2 * stem], restored[2 * stem + 1]];
      if (channels.length === 2) return [first, second];
      return [first.map((value, index) => 0.5 * (value + second[index]))];
    });
    await onOutput({ start: windowStart, stems });
    for (const signal of [...sums, weightSums]) {
      signal.copyWithin(0, length);
      signal.fill(0, segment - length);
    }
    windowStart = end;
  };

  const offsets = chunkOffsets(samples, segment, stride, alignLast);

  /** The normalized chunk at `offsets[index]` and its spectrum. @param {number} index */
  const prepare = index => {
    const offset = offsets[index];
    const length = Math.min(segment, samples - offset);
    const padded = paddedLength(length);
    const frames = frameCount(padded);
    const plane = BINS * frames;
    const [first, second] = [left, right].map(channel => {
      const chunk = new Float32Array(padded); // zeros after the audio, like F.pad
      for (let at = 0; at < length; at++) chunk[at] = (channel[offset + at] - mean) / deviation;
      return chunk;
    });
    const spectrum = new Float32Array(4 * plane);
    stftPair(first, second, padded, spectrum, [0, plane, 2 * plane, 3 * plane]);
    return { offset, length, frames, plane, spectrum };
  };

  /** Adds a chunk's stems to the running sums. @param {ReturnType<typeof prepare>} chunk @param {Float32Array} stems */
  const accumulate = ({ offset, length, frames, plane }, stems) => {
    // Signal s = 2 * stem + channel has its re/im planes at 2s and 2s + 1; two signals per iSTFT
    const outFirst = new Float32Array(length);
    const outSecond = new Float32Array(length);
    const at = offset - windowStart;
    for (let signal = 0; signal < SIGNALS; signal += 2) {
      const planes = [2 * signal, 2 * signal + 1, 2 * signal + 2, 2 * signal + 3].map(
        p => p * plane
      );
      istftPair(stems, planes, frames, outFirst, outSecond, length);
      for (const [pair, output] of [outFirst, outSecond].entries()) {
        const target = sums[signal + pair];
        for (let index = 0; index < length; index++)
          target[at + index] += weights[index] * output[index];
      }
    }
    for (let index = 0; index < length; index++) weightSums[at + index] += weights[index];
  };

  // A pipeline: while the model runs chunk k, the CPU prepares chunk k + 1, and while the model
  // runs k + 1, it reconstructs k. The model never has two chunks at once.
  let current = prepare(0);
  let running = runChunk(current.spectrum, current.frames);
  for (let index = 0; index < offsets.length; index++) {
    const upcoming = index + 1 < offsets.length ? prepare(index + 1) : null;
    const stems = await running;
    signal?.throwIfAborted();
    if (upcoming) running = runChunk(upcoming.spectrum, upcoming.frames);
    accumulate(current, stems);
    onProgress?.(index + 1, offsets.length);
    await emit(upcoming ? upcoming.offset : samples);
    current = upcoming;
  }
}

/**
 * Gathers separate()'s output into whole stems, for short tracks and tests.
 * @param {number} samples
 * @param {number} channels
 */
export function collectStems(samples, channels) {
  const stems = STEMS.map(() => Array.from({ length: channels }, () => new Float32Array(samples)));
  return {
    stems,
    /** @param {Output} output */
    onOutput: ({ start, stems: part }) =>
      part.forEach((stem, index) =>
        stem.forEach((signal, channel) => stems[index][channel].set(signal, start))
      )
  };
}

/**
 * Separates a track at any sample rate, as steammeros does: to 44.1 kHz for the model, then each
 * stem back to the track's rate (resample.js), a stretch at a time. The stems have the length
 * steammeros gives them (sometimes a sample shorter than the track).
 * @param {Float32Array[]} channels one or two channels
 * @param {number} sampleRate
 * @param {RunChunk} runChunk
 * @param {Parameters<typeof separate>[2]} options
 */
export async function separateTrack(channels, sampleRate, runChunk, { onOutput, ...options }) {
  if (sampleRate === SAMPLE_RATE) return separate(channels, runChunk, { onOutput, ...options });
  const supported =
    sampleRate >= 8000 &&
    sampleRate <= 384000 &&
    resamplingPractical(sampleRate, SAMPLE_RATE) &&
    resamplingPractical(SAMPLE_RATE, sampleRate);
  if (!supported) throw new Error(`Sample rate not supported: ${sampleRate} Hz`);

  const toModel = createResampler(sampleRate, SAMPLE_RATE);
  const back = createResampler(SAMPLE_RATE, sampleRate);
  const input = channels.map(channel => toModel.run(channel));
  const modelLength = input[0].length;
  /** @type {ReturnType<ReturnType<typeof createResampler>['stream']>[][] | null} */
  let streams = null;
  let start = 0;
  await separate(input, runChunk, {
    ...options,
    onOutput: async ({ stems }) => {
      streams ??= stems.map(stem => stem.map(() => back.stream(modelLength)));
      const converted = stems.map((stem, index) =>
        stem.map((signal, channel) => streams[index][channel].push(signal))
      );
      const length = converted[0][0].length;
      if (length === 0) return;
      await onOutput({ start, stems: converted });
      start += length;
    }
  });
}
