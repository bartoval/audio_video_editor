// @ts-check

import { downloadFromUrl } from '../../../lib';
import { getUuid } from '../../../services/workspace';
import * as LocalMedia from '../../../services/local/LocalMedia';
import { LABEL } from '../../../config/constants';
import {
  audioBufferToWavBlob,
  blobToAudioBuffer
} from '../../../lib/audio/utils/AudioBufferSerializer';

/**
 * Download a library audio from this device: the file as imported, or decoded and written as WAV
 * @param {{ id: string, name?: string, format?: string }} item
 * @param {'original' | 'wav'} format
 */
export async function downloadAudio(item, format) {
  const record = await LocalMedia.audioRecord(getUuid(), item.id);

  if (!record?.blob) {
    throw new Error(LABEL.AUDIO_MISSING);
  }

  const originalFormat = record.metadata?.format || item.format;

  if (format === 'original' || originalFormat === format) {
    await downloadFromUrl(
      await LocalMedia.audioUrl(item.id),
      record.metadata?.filename || `${item.name}.${originalFormat}`
    );

    return;
  }

  const url = URL.createObjectURL(audioBufferToWavBlob(await blobToAudioBuffer(record.blob)));

  try {
    await downloadFromUrl(url, `${item.name || 'audio'}.wav`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
