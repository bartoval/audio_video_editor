// @ts-check

/**
 * Decodes thumbnails of a video track with WebCodecs, in two passes:
 * 1. keyframes only: they decode on their own, so a rough strip of the whole
 *    video arrives in a fraction of a second;
 * 2. every sample in order, keeping one frame per grid step: one sequential
 *    decode instead of one seek per thumbnail.
 */

/** @typedef {import('./mp4').Mp4Track} Mp4Track */
/** @typedef {import('./mp4').Mp4Sample} Mp4Sample */

/** Most keyframes decoded in the first pass */
const MAX_KEYFRAMES = 120;
/** Samples queued in the decoder before waiting */
const QUEUE_LIMIT = 16;
/** Bytes read from the file at once in the second pass */
const READ_SIZE = 4 * 1024 * 1024;

/**
 * Whether this browser can decode the track.
 * @param {Mp4Track} track
 */
export async function canDecode(track) {
  if (typeof VideoDecoder === 'undefined' || typeof OffscreenCanvas === 'undefined') return false;

  try {
    return Boolean((await VideoDecoder.isConfigSupported(configOf(track))).supported);
  } catch {
    return false;
  }
}

/** @param {Mp4Track} track */
function configOf(track) {
  return {
    codec: track.codec,
    codedWidth: track.codedWidth,
    codedHeight: track.codedHeight,
    ...(track.description && { description: track.description })
  };
}

/**
 * Display size of a thumbnail, height fixed.
 * @param {Mp4Track} track
 * @param {number} height
 */
export function thumbSize(track, height) {
  const turned = track.rotation === 90 || track.rotation === 270;
  const width = turned ? track.codedHeight : track.codedWidth;
  const tall = turned ? track.codedWidth : track.codedHeight;

  return { width: Math.max(height, Math.round((height * width) / tall)), height };
}

/**
 * @param {Mp4Track} track
 * @param {{ width: number, height: number }} size
 * @returns {(frame: VideoFrame) => Promise<Blob>}
 */
function painter(track, { width, height }) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = /** @type {OffscreenCanvasRenderingContext2D} */ (canvas.getContext('2d'));
  const turned = track.rotation === 90 || track.rotation === 270;

  return frame => {
    ctx.save();
    ctx.translate(width / 2, height / 2);
    ctx.rotate((track.rotation * Math.PI) / 180);
    const w = turned ? height : width;
    const h = turned ? width : height;
    ctx.drawImage(frame, -w / 2, -h / 2, w, h);
    ctx.restore();

    // The bitmap is copied now, so the canvas can be reused at once
    return canvas.convertToBlob({ type: 'image/webp', quality: 0.8 });
  };
}

/**
 * @param {VideoDecoder} decoder
 * @param {AbortSignal} signal
 */
async function room(decoder, signal) {
  while (decoder.decodeQueueSize > QUEUE_LIMIT) {
    if (signal.aborted) return;
    await new Promise(resolve => {
      decoder.addEventListener('dequeue', resolve, { once: true });
      setTimeout(resolve, 20); // browsers without the dequeue event
    });
  }
}

/**
 * @param {Mp4Sample} sample
 * @param {ArrayBuffer} buffer
 * @param {number} bufferStart - file offset of buffer[0]
 */
function chunkOf(sample, buffer, bufferStart) {
  return new EncodedVideoChunk({
    type: sample.key ? 'key' : 'delta',
    timestamp: Math.round(sample.time * 1e6),
    data: new Uint8Array(buffer, sample.offset - bufferStart, sample.size)
  });
}

/**
 * Runs one decoding pass, calling onFrame for each frame in presentation order.
 * @param {Blob} blob
 * @param {Mp4Track} track
 * @param {Mp4Sample[]} samples - in decode order
 * @param {(frame: VideoFrame) => void} onFrame - must not keep the frame
 * @param {AbortSignal} signal
 */
async function decodePass(blob, track, samples, onFrame, signal) {
  /** @type {Error | null} */
  let failure = null;
  const decoder = new VideoDecoder({
    output: frame => {
      try {
        if (!signal.aborted) onFrame(frame);
      } finally {
        frame.close();
      }
    },
    error: error => {
      failure = error;
    }
  });
  decoder.configure(configOf(track));

  try {
    for (let i = 0; i < samples.length && !signal.aborted && !failure;) {
      // Read a run of consecutive samples at once
      const start = samples[i].offset;
      let j = i + 1;
      let end = start + samples[i].size;
      while (
        j < samples.length &&
        samples[j].offset >= end &&
        samples[j].offset + samples[j].size - start <= READ_SIZE
      ) {
        end = samples[j].offset + samples[j].size;
        j++;
      }
      const buffer = await blob.slice(start, end).arrayBuffer();

      for (; i < j && !signal.aborted && !failure; i++) {
        await room(decoder, signal);
        decoder.decode(chunkOf(samples[i], buffer, start));
      }
    }

    if (!signal.aborted && !failure) await decoder.flush();
  } finally {
    if (decoder.state !== 'closed') decoder.close();
  }

  if (failure) throw failure;
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
}

/**
 * Keyframes spread evenly over the video, at most `limit`.
 * @param {Mp4Sample[]} samples
 * @param {number} limit
 */
function spreadKeyframes(samples, limit) {
  const keys = samples.filter(s => s.key);
  if (keys.length <= limit) return keys;

  return Array.from({ length: limit }, (_, i) => keys[Math.floor((i * keys.length) / limit)]);
}

/**
 * Decodes the thumbnails of a track.
 * @param {Blob} blob - the whole file
 * @param {Mp4Track} track
 * @param {Object} options
 * @param {number} options.interval - seconds between grid thumbnails
 * @param {{ width: number, height: number }} options.size
 * @param {AbortSignal} options.signal
 * @param {(time: number, image: Blob) => void} options.onPreview - first pass, keyframe thumbnails
 * @returns {Promise<Blob[]>} grid thumbnails: index i is time i * interval
 */
export async function decodeThumbnails(blob, track, { interval, size, signal, onPreview }) {
  const paint = painter(track, size);
  /** @type {Promise<void>[]} */
  const pending = [];

  await decodePass(
    blob,
    track,
    spreadKeyframes(track.samples, MAX_KEYFRAMES),
    frame => {
      const time = frame.timestamp / 1e6;
      pending.push(paint(frame).then(image => !signal.aborted && onPreview(time, image)));
    },
    signal
  );

  const duration = Math.max(...track.samples.map(s => s.time));
  const halfFrame = duration / track.samples.length / 2;
  /** @type {Promise<Blob>[]} */
  const grid = [];

  await decodePass(
    blob,
    track,
    track.samples,
    frame => {
      const time = frame.timestamp / 1e6;
      if (time + halfFrame < grid.length * interval) return;

      const image = paint(frame);
      // A long frame covers every grid step up to its time
      while (grid.length * interval <= time + halfFrame) grid.push(image);
    },
    signal
  );

  await Promise.all(pending);

  return Promise.all(grid);
}
