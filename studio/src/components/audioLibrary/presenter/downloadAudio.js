// @ts-check

import { downloadFromUrl } from '../../../lib';
import { getUuid } from '../../../services/workspace';
import * as LocalMedia from '../../../services/local/LocalMedia';
import { LABEL } from '../../../config/constants';
/**
 * Download a library audio from this device: the file as imported, or as a WAV at the project's
 * rate (its conformed copy; for an audio made here, kept only that way, always)
 * @param {{ id: string, name?: string, format?: string }} item
 * @param {'original' | 'wav'} format
 */
export async function downloadAudio(item, format) {
  const uuid = getUuid();
  const record = await LocalMedia.audioRecord(uuid, item.id);

  if (!record?.blob && !record?.media) {
    throw new Error(LABEL.AUDIO_MISSING);
  }

  const originalFormat = record.metadata?.format || item.format;
  const kept = Boolean(record.blob) || record.media.original;

  if (kept && (format === 'original' || originalFormat === format)) {
    await downloadFromUrl(
      await LocalMedia.audioUrl(item.id),
      record.metadata?.filename || `${item.name}.${originalFormat}`
    );

    return;
  }

  const url = URL.createObjectURL(await LocalMedia.audioWav(uuid, item.id));

  try {
    await downloadFromUrl(url, `${item.name || 'audio'}.wav`);
  } finally {
    URL.revokeObjectURL(url);
  }
}
