// @ts-check

import { isAiff, readAiff } from './aiff';

/**
 * An audio file decoded at its own rate, in pieces (ADR 016, section 2): mediabunny reads the
 * container, WebCodecs decodes (PCM WAV is read by mediabunny itself, AIFF by our reader). What
 * the container marks as priming (samples before time 0: an encoder's delay) is dropped. Works in
 * a worker; never holds the whole file decoded.
 */

/** No container we read, or a codec this browser's WebCodecs cannot decode: the caller falls back */
export class UndecodableError extends Error {}

/**
 * @typedef {Object} SourceInfo
 * @property {number} sampleRate - the file's own
 * @property {number} channels
 * @property {string} codec - mediabunny's name for it
 */

/**
 * @param {Blob} file
 * @param {(channels: Float32Array[]) => (void | Promise<void>)} onPiece - planar, in order
 * @param {(info: SourceInfo) => void} [onInfo] - before the first piece
 * @returns {Promise<SourceInfo & { frames: number }>}
 */
export async function decodeSource(file, onPiece, onInfo) {
  if (await isAiff(file)) return readAiff(file, onPiece, onInfo);

  const { ALL_FORMATS, AudioSampleSink, BlobSource, Input } = await import('mediabunny');
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    if (!track) throw new UndecodableError('No audio track this reader knows');
    if (!(await track.canDecode())) throw new UndecodableError(`No decoder for ${track.codec}`);

    const info = {
      sampleRate: track.sampleRate,
      channels: track.numberOfChannels,
      codec: String(track.codec)
    };
    onInfo?.(info);

    let frames = 0;
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        // Priming: the frames before time 0
        const skip =
          sample.timestamp < 0
            ? Math.min(sample.numberOfFrames, Math.round(-sample.timestamp * info.sampleRate))
            : 0;
        const count = sample.numberOfFrames - skip;
        if (count <= 0) continue;
        const planes = Array.from({ length: info.channels }, (_, channel) => {
          const plane = new Float32Array(count);
          sample.copyTo(plane, {
            planeIndex: Math.min(channel, sample.numberOfChannels - 1),
            format: 'f32-planar',
            frameOffset: skip,
            frameCount: count
          });
          return plane;
        });
        await onPiece(planes);
        frames += count;
      } finally {
        sample.close();
      }
    }
    return { ...info, frames };
  } finally {
    input.dispose();
  }
}
