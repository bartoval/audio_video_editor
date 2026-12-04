// @ts-check

/**
 * Waveform peaks: a compact min/max summary of a whole audio file, computed once and
 * stored, so a waveform can be drawn without decoding the file again.
 *
 * Layout: one bucket per BUCKET_FRAMES frames, for each channel. Channel c fills
 * data[c * buckets * 2 ...] with its buckets: data[... + 2 * i] is the max of bucket i,
 * data[... + 2 * i + 1] its min.
 */

/**
 * @typedef {Object} Peaks
 * @property {number} sampleRate - frames per second of the source the peaks were computed from
 * @property {number} length - total frames of the source
 * @property {number} bucket - frames summarized by one min/max pair
 * @property {number} channels - channels of the source, each with its own buckets
 * @property {Float32Array} data - max/min per bucket, one channel after the other
 */

const BUCKET_FRAMES = 256;

/** Buckets reduced before yielding to the event loop (~2M frames per channel) */
const BUCKETS_PER_SLICE = 8192;

/**
 * Reduce buckets [from, to) of each channel into its part of `data`.
 * @param {Float32Array[]} channels
 * @param {number} length
 * @param {number} bucket
 * @param {Float32Array} data
 * @param {number} from
 * @param {number} to
 */
function reduceBuckets(channels, length, bucket, data, from, to) {
  const buckets = data.length / (2 * channels.length);

  for (let c = 0; c < channels.length; c++) {
    const channel = channels[c];
    const offset = c * buckets * 2;

    for (let b = from; b < to; b++) {
      const start = b * bucket;
      const end = Math.min(start + bucket, length);
      let max = 0;
      let min = 0;

      for (let i = start; i < end; i++) {
        const value = channel[i];

        if (value > max) max = value;
        if (value < min) min = value;
      }

      data[offset + (b << 1)] = max;
      data[offset + (b << 1) + 1] = min;
    }
  }
}

/**
 * Compute peaks synchronously.
 * @param {Float32Array[]} channels
 * @param {number} length
 * @param {number} sampleRate
 * @param {number} [bucket]
 * @returns {Peaks}
 */
export function computePeaks(channels, length, sampleRate, bucket = BUCKET_FRAMES) {
  const buckets = Math.ceil(length / bucket);
  const data = new Float32Array(buckets * 2 * channels.length);

  reduceBuckets(channels, length, bucket, data, 0, buckets);

  return { sampleRate, length, bucket, channels: channels.length, data };
}

/**
 * Peaks built a piece at a time from interleaved frames, as the import writes them (ADR 016):
 * the same as computePeaks over the whole audio
 * @param {number} channels
 * @param {number} sampleRate
 * @param {number} [bucket]
 */
export function createPeaksBuilder(channels, sampleRate, bucket = BUCKET_FRAMES) {
  /** @type {number[][]} max, min of each bucket, per channel */
  const pairs = Array.from({ length: channels }, () => []);
  const max = new Float64Array(channels);
  const min = new Float64Array(channels);
  let inBucket = 0;
  let length = 0;

  const close = () => {
    for (let c = 0; c < channels; c++) {
      pairs[c].push(max[c], min[c]);
      max[c] = 0;
      min[c] = 0;
    }
    inBucket = 0;
  };

  return {
    /** @param {Float32Array} interleaved */
    add(interleaved) {
      const frames = interleaved.length / channels;
      for (let i = 0; i < frames; i++) {
        for (let c = 0; c < channels; c++) {
          const value = interleaved[i * channels + c];
          if (value > max[c]) max[c] = value;
          if (value < min[c]) min[c] = value;
        }
        if (++inBucket === bucket) close();
      }
      length += frames;
    },
    /** @returns {Peaks} */
    finish() {
      if (inBucket) close();
      const data = new Float32Array(pairs.reduce((sum, channel) => sum + channel.length, 0));
      pairs.reduce((at, channel) => (data.set(channel, at), at + channel.length), 0);
      return { sampleRate, length, bucket, channels, data };
    }
  };
}

/**
 * Compute peaks of an AudioBuffer in slices, yielding between them so a long file
 * never blocks the main thread for more than a few milliseconds.
 * @param {AudioBuffer} audioBuffer
 * @param {number} [bucket]
 * @returns {Promise<Peaks>}
 */
export async function computePeaksFromBuffer(audioBuffer, bucket = BUCKET_FRAMES) {
  const { length, sampleRate, numberOfChannels } = audioBuffer;
  const channels = [];

  for (let c = 0; c < numberOfChannels; c++) {
    channels.push(audioBuffer.getChannelData(c));
  }

  const buckets = Math.ceil(length / bucket);
  const data = new Float32Array(buckets * 2 * channels.length);

  for (let from = 0; from < buckets; from += BUCKETS_PER_SLICE) {
    reduceBuckets(
      channels,
      length,
      bucket,
      data,
      from,
      Math.min(from + BUCKETS_PER_SLICE, buckets)
    );

    if (from + BUCKETS_PER_SLICE < buckets) {
      await new Promise(resolve => setTimeout(resolve, 0));
    }
  }

  return { sampleRate, length, bucket, channels: channels.length, data };
}

/**
 * Whether the peaks are fine enough to draw at this zoom (one pixel must cover at
 * least one bucket). Finer zooms need the decoded audio.
 * @param {Peaks} peaks
 * @param {number} secondsPerPixel
 */
export function canDrawAt(peaks, secondsPerPixel) {
  return secondsPerPixel * peaks.sampleRate >= peaks.bucket;
}

/**
 * Min/max of `columns` equal slices of a time range, from the peaks of all channels
 * merged. Output: interleaved max/min, 2 values per column. A slice finer than a bucket
 * repeats that bucket (see canDrawAt).
 * @param {Peaks} peaks
 * @param {{ columns: number, start?: number, end?: number }} options - range in seconds
 * @returns {Float32Array}
 */
export function peaksToColumns(
  peaks,
  { columns, start = 0, end = peaks.length / peaks.sampleRate }
) {
  const count = Math.max(1, Math.floor(columns));
  const { data, bucket, sampleRate } = peaks;
  const channelCount = peaks.channels || 1;
  const buckets = data.length / (2 * channelCount);
  const startFrame = start * sampleRate;
  const framesPerColumn = ((end - start) * sampleRate) / count;
  const out = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const from = Math.max(0, Math.floor((startFrame + i * framesPerColumn) / bucket));
    const to = Math.min(
      buckets,
      Math.max(from + 1, Math.ceil((startFrame + (i + 1) * framesPerColumn) / bucket))
    );
    let max = 0;
    let min = 0;

    for (let c = 0; c < channelCount; c++) {
      const offset = c * buckets * 2;

      for (let b = from; b < to; b++) {
        const bucketMax = data[offset + (b << 1)];
        const bucketMin = data[offset + (b << 1) + 1];

        if (bucketMax > max) max = bucketMax;
        if (bucketMin < min) min = bucketMin;
      }
    }

    out[i << 1] = max;
    out[(i << 1) + 1] = min;
  }

  return out;
}

/**
 * Min/max of `columns` equal slices of a time range, read from the samples (all channels
 * merged). When a slice holds no whole frame it takes the nearest one, so deep zooms
 * still follow the signal.
 * @param {AudioBuffer} buffer
 * @param {{ columns: number, start?: number, end?: number }} options - range in seconds
 * @returns {Float32Array}
 */
export function bufferToColumns(buffer, { columns, start = 0, end = buffer.duration }) {
  const count = Math.max(1, Math.floor(columns));
  const { length, sampleRate, numberOfChannels } = buffer;
  const channels = [];

  for (let c = 0; c < numberOfChannels; c++) {
    channels.push(buffer.getChannelData(c));
  }

  const startFrame = start * sampleRate;
  const framesPerColumn = ((end - start) * sampleRate) / count;
  const out = new Float32Array(count * 2);

  for (let i = 0; i < count; i++) {
    const from = Math.max(0, Math.floor(startFrame + i * framesPerColumn));
    const to = Math.min(
      length,
      Math.max(from + 1, Math.floor(startFrame + (i + 1) * framesPerColumn))
    );

    if (from >= to) {
      continue;
    }

    let max = -Infinity;
    let min = Infinity;

    for (let c = 0; c < channels.length; c++) {
      const samples = channels[c];

      for (let f = from; f < to; f++) {
        const value = samples[f];

        if (value > max) max = value;
        if (value < min) min = value;
      }
    }

    out[i << 1] = max;
    out[(i << 1) + 1] = min;
  }

  return out;
}
