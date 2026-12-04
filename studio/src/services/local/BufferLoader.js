// @ts-check

import { getUuid } from '../workspace';
import * as LocalMedia from './LocalMedia';
import * as MediaFiles from './MediaFiles';
import * as WaveformPeaks from './WaveformPeaks';
import { interleave, wavHeader } from './TempWav';
import { blobToAudioBuffer } from '../../lib/audio/utils/AudioBufferSerializer';

/** @typedef {import('../../lib/audio/nodes/Buffer').AudioLoader} AudioLoader */

/**
 * The audio a clip plays, from this device: library files, their waveform peaks and renders.
 * What lib/audio's Buffer reads and writes through.
 *
 * @implements {AudioLoader}
 */
export default class BufferLoader {
  /**
   * A whole audio at the project's rate: its conformed copy read as it is (ADR 016), or, for an
   * audio not moved to its files yet, its blob decoded as before
   * @param {string} idTrack
   */
  async loadFromCache(idTrack) {
    const workspaceUuid = getUuid();
    const record = await LocalMedia.audioRecord(workspaceUuid, idTrack);

    if (record?.media) {
      const { channels, frames, rate } = record.media;
      const planes = await MediaFiles.readConformed(workspaceUuid, idTrack, channels);
      const buffer = new AudioBuffer({
        length: frames,
        numberOfChannels: channels,
        sampleRate: rate
      });
      planes.forEach((plane, channel) => buffer.copyToChannel(plane, channel));
      return buffer;
    }

    return record?.blob ? blobToAudioBuffer(record.blob) : null;
  }

  /**
   * Stored waveform peaks of a whole file
   * @param {string} idTrack
   */
  loadPeaks(idTrack) {
    return WaveformPeaks.get(getUuid(), idTrack);
  }

  /**
   * Store the waveform peaks of a whole decoded file (no-op when already stored)
   * @param {string} idTrack
   * @param {AudioBuffer} buffer
   */
  savePeaks(idTrack, buffer) {
    return WaveformPeaks.saveFromBuffer(getUuid(), idTrack, buffer);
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
   * A region of an audio, in seconds, read alone from its conformed copy; null for an audio not
   * moved to its files yet (Buffer then cuts it from the whole file)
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

    // The frames crop() would cut from the whole file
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
