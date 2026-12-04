// @ts-check

import { getUuid } from '../workspace';
import * as LocalMedia from './LocalMedia';
import * as MediaFiles from './MediaFiles';
import * as WaveformPeaks from './WaveformPeaks';
import {
  audioBufferToWavBlob,
  blobToAudioBuffer
} from '../../lib/audio/utils/AudioBufferSerializer';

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
   * Store a render (derived audio) on this device, under its id (renderId)
   * @param {string} id
   * @param {AudioBuffer} buffer
   */
  async saveRender(id, buffer) {
    const blob = await audioBufferToWavBlob(buffer);

    return LocalMedia.store(getUuid(), id, blob, { filename: id }, 'derived');
  }
}
