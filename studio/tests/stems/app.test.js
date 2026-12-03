import { describe, it, expect } from 'vitest';
import * as Workspace from '../../src/services/workspace';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import * as StemsService from '../../src/services/StemsService';
import { removeModel } from '../../src/lib/stems/model';
import { wavHeader, interleave } from '../../src/services/local/TempWav';
import { LABEL } from '../../src/config/constants';

const RATE = 48000;
const SECONDS = 8;

/** A stereo 48 kHz WAV of a few tones, as a library import would get it. */
function toneFile() {
  const frames = RATE * SECONDS;
  const tone = (frequency, gain) =>
    Float32Array.from(
      { length: frames },
      (_, index) => gain * Math.sin((2 * Math.PI * frequency * index) / RATE)
    );
  const left = tone(110, 0.3).map(
    (value, index) => value + 0.2 * Math.sin((2 * Math.PI * 440 * index) / RATE)
  );
  const right = tone(220, 0.3);
  const data = interleave([left, right]);
  return new File([wavHeader(frames, 2, RATE), data], 'tones.wav', { type: 'audio/wav' });
}

describe('stems in the app', () => {
  it(
    'separates a library audio into four library audios at its own rate',
    { timeout: 300_000 },
    async () => {
      expect(await StemsService.canSeparateHere(), 'WebGPU on a GPU').toBe(true);
      Workspace.init(`stems-test-${crypto.randomUUID()}`);
      await removeModel();
      expect(await StemsService.needsModelDownload()).toBe(true);

      const { metadata } = await LocalMedia.importAudio(toneFile());
      const progress = [];
      await StemsService.separateAudio(
        { id: metadata.id, name: metadata.name },
        { onProgress: fraction => progress.push(fraction) }
      );

      expect(await StemsService.needsModelDownload()).toBe(false);
      expect(progress.at(-1)).toBe(1);
      expect(progress.every((value, index) => index === 0 || value >= progress[index - 1])).toBe(
        true
      );

      const library = Object.values(await LocalMedia.library());
      const stems = Object.values(LABEL.STEM_NAMES).map(label =>
        library.find(item => item.name === `tones – ${label}`)
      );
      for (const stem of stems) {
        expect(stem, 'stem in the library').toBeDefined();
        const record = await LocalMedia.audioRecord(Workspace.getUuid(), stem.id);
        const buffer = await new OfflineAudioContext(1, 1, RATE).decodeAudioData(
          await record.blob.arrayBuffer()
        );
        expect(buffer.numberOfChannels).toBe(2);
        // steammeros' length rule: at most a sample shorter than the track
        expect(RATE * SECONDS - buffer.length).toBeLessThanOrEqual(1);
        // The WAV's own rate, from its header
        const header = new DataView(await record.blob.slice(24, 28).arrayBuffer());
        expect(header.getUint32(0, true)).toBe(RATE);
      }
    }
  );
});
