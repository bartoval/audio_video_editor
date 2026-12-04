// @ts-check

import { getUuid } from '../workspace';
import * as LocalMedia from './LocalMedia';
import * as MediaFiles from './MediaFiles';
import * as WaveformPeaks from './WaveformPeaks';
import { interleave, wavHeader } from './TempWav';

/** @typedef {import('../../lib/audio/engine/types').AudioLoader} AudioLoader */

/**
 * The audio a clip plays, from this device: library files, their waveform peaks and renders.
 * What the audio engine reads and writes through.
 *
 * @implements {AudioLoader}
 */
export default class BufferLoader {
  /**
   * Stored waveform peaks of a whole file
   * @param {string} idTrack
   */
  loadPeaks(idTrack) {
    return WaveformPeaks.get(getUuid(), idTrack);
  }

  /**
   * Where an audio's conformed copy is and what it holds, for the mixer's reader (ADR 016); null
   * when it is not on this device
   * @param {string} idTrack
   */
  async describe(idTrack) {
    const uuid = getUuid();
    const media = (await LocalMedia.audioRecord(uuid, idTrack))?.media;

    return media ? { uuid, id: idTrack, channels: media.channels, frames: media.frames } : null;
  }

  /**
   * A region of an audio, in seconds, read alone from its conformed copy; null when it is not on
   * this device
   * @param {string} idTrack
   * @param {number} start
   * @param {number | undefined} end - the file's end when undefined
   */
  async loadRegion(idTrack, start, end) {
    const workspaceUuid = getUuid();
    const media = (await LocalMedia.audioRecord(workspaceUuid, idTrack))?.media;

    if (!media) {
      return null;
    }

    // Whole frames, the nearest ones to its start and its end
    const range = {
      start: Math.round(start * media.rate),
      end: end === undefined ? media.frames : Math.min(Math.round(end * media.rate), media.frames)
    };
    const planes = await MediaFiles.readConformed(workspaceUuid, idTrack, media.channels, range);
    const buffer = new AudioBuffer({
      length: Math.max(1, range.end - range.start),
      numberOfChannels: media.channels,
      sampleRate: media.rate
    });
    planes.forEach((plane, channel) => buffer.copyToChannel(plane, channel));
    return buffer;
  }

  /**
   * Store a render (derived audio) on this device, under its id (renderId): conformed only, as
   * audio made here is (ADR 016)
   * @param {string} id
   * @param {AudioBuffer} buffer
   */
  async saveRender(id, buffer) {
    // Its samples as they are, float32: the conformed copy keeps them exactly
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
      buffer.getChannelData(c)
    );
    const blob = new Blob(
      [wavHeader(buffer.length, channels.length, buffer.sampleRate), interleave(channels)],
      { type: 'audio/wav' }
    );

    return LocalMedia.storeConformed(getUuid(), id, blob, {
      kind: 'derived',
      metadata: { filename: id }
    });
  }
}
