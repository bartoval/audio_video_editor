// @ts-check

import { isAiff, readAiff } from './aiff';
import { mp3Length, mp4Duration, opusGranules } from './containers';

/**
 * An audio file decoded at its own rate, in pieces (ADR 016, section 2): mediabunny reads the
 * container, WebCodecs decodes (PCM WAV is read by mediabunny itself, AIFF by our reader). The
 * audio is the file's without its encoder's delay and padding, as the container declares them:
 * an MP3's LAME tag, an MP4's edit list, an Ogg Opus stream's granules. Where those are missing
 * or not understood, and for the codecs whose trims we do not trust (Vorbis, raw AAC), the file
 * is not decoded here: the caller lets the browser decode it (decodeAudioData), so each browser
 * keeps the alignment its saved projects have. Works in a worker; never holds the file decoded.
 */

/** The browser decodes this file instead (the fallback): why, and the file's rate if known */
export class UndecodableError extends Error {
  /**
   * @param {string} reason
   * @param {number | null} [sampleRate]
   */
  constructor(reason, sampleRate = null) {
    super(reason);
    this.sampleRate = sampleRate;
  }
}

/**
 * @typedef {Object} SourceInfo
 * @property {number} sampleRate - the file's own
 * @property {number} channels
 * @property {string} codec
 */

/**
 * The frames the container declares, null to take all that decode, or the fallback
 * @param {Blob} file
 * @param {import('mediabunny').InputFormat} format
 * @param {SourceInfo} info
 * @param {typeof import('mediabunny')} formats
 * @returns {Promise<number | null>}
 */
async function declaredFrames(
  file,
  format,
  { codec, sampleRate },
  { FLAC, MP3, MP4, OGG, QTFF, WAVE }
) {
  if (format === WAVE && codec.startsWith('pcm-')) return null;
  if (format === FLAC && codec === 'flac') return null;
  if (format === MP3 && codec === 'mp3') {
    const frames = await mp3Length(file);
    if (frames === null) throw new UndecodableError('An MP3 without a LAME tag', sampleRate);
    return frames;
  }
  if ((format === MP4 || format === QTFF) && codec === 'aac') {
    const seconds = await mp4Duration(file);
    if (seconds === null) throw new UndecodableError('An MP4 without an edit list', sampleRate);
    return Math.round(seconds * sampleRate);
  }
  if (format === OGG && codec === 'opus') {
    const granules = await opusGranules(file);
    if (!granules || granules.start !== 0) {
      throw new UndecodableError('An Opus stream that does not start at granule 0', sampleRate);
    }
    return granules.end - granules.preSkip;
  }
  throw new UndecodableError(`${codec} in this container: no trim we trust`, sampleRate);
}

/**
 * @param {Blob} file
 * @param {(channels: Float32Array[]) => (void | Promise<void>)} onPiece - planar, in order
 * @param {(info: SourceInfo) => void} [onInfo] - before the first piece
 * @returns {Promise<SourceInfo & { frames: number }>}
 * @throws {UndecodableError} before any piece, or after some if fewer decode than declared
 */
export async function decodeSource(file, onPiece, onInfo) {
  if (await isAiff(file)) return readAiff(file, onPiece, onInfo);

  const mediabunny = await import('mediabunny');
  const { ALL_FORMATS, AudioSampleSink, BlobSource, Input } = mediabunny;
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });

  try {
    const track = await input.getPrimaryAudioTrack().catch(() => null);
    if (!track) throw new UndecodableError('No audio track this reader knows');
    const info = {
      sampleRate: track.sampleRate,
      channels: track.numberOfChannels,
      codec: String(track.codec)
    };
    const declared = await declaredFrames(file, await input.getFormat(), info, mediabunny);
    if (!(await track.canDecode())) {
      throw new UndecodableError(`No decoder for ${info.codec}`, info.sampleRate);
    }
    onInfo?.(info);

    let frames = 0;
    for await (const sample of new AudioSampleSink(track).samples()) {
      try {
        // Priming: the frames before time 0
        const skip =
          sample.timestamp < 0
            ? Math.min(sample.numberOfFrames, Math.round(-sample.timestamp * info.sampleRate))
            : 0;
        const left = declared === null ? Infinity : declared - frames;
        const count = Math.min(sample.numberOfFrames - skip, left);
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
      if (frames === declared) break;
    }
    if (declared !== null && frames < declared) {
      throw new UndecodableError(`Decoded ${frames} of ${declared} frames`, info.sampleRate);
    }
    return { ...info, frames };
  } finally {
    input.dispose();
  }
}
