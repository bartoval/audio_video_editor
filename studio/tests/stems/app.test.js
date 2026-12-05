import { describe, it, expect } from 'vitest';
import * as Workspace from '../../src/services/workspace';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import * as StemsService from '../../src/services/StemsService';
import { HTDEMUCS, SCNET_LARGE, removeModel } from '../../src/lib/stems/model';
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

/**
 * Separates the tones on `engine` from a first download of its model, and checks the four stems
 * in the library; returns them decoded, [stem][channel].
 * @param {'gpu' | 'cpu'} engine
 */
async function separateTones(engine) {
  Workspace.init(`stems-test-${crypto.randomUUID()}`);
  await removeModel(engine === 'gpu' ? SCNET_LARGE : HTDEMUCS);
  expect(await StemsService.modelDownload(engine)).toBeGreaterThan(0);

  const { metadata } = await LocalMedia.importAudio(toneFile());
  const progress = [];
  const downloads = [];
  await StemsService.separateAudio(
    { id: metadata.id, name: metadata.name },
    {
      engine,
      onDownload: (received, total) => downloads.push({ received, total, before: progress.length }),
      onProgress: fraction => progress.push(fraction)
    }
  );

  expect(await StemsService.modelDownload(engine)).toBe(0);
  // The whole model, before the separation started
  const { received, total, before } = downloads.at(-1);
  expect(received).toBe(total);
  expect(before).toBe(0);
  expect(progress.at(-1)).toBe(1);
  expect(progress.every((value, index) => index === 0 || value >= progress[index - 1])).toBe(true);

  const library = Object.values(await LocalMedia.library());
  const stems = Object.values(LABEL.STEM_NAMES).map(label =>
    library.find(item => item.name === `tones – ${label}`)
  );
  const decoded = [];
  for (const stem of stems) {
    expect(stem, 'stem in the library').toBeDefined();
    // Kept conformed only (ADR 016), at the project's rate, which is the tones' own
    const { sampleRate, channels } = await LocalMedia.conformedAudio(Workspace.getUuid(), stem.id);
    expect(sampleRate).toBe(RATE);
    expect(channels).toHaveLength(2);
    // steammeros' length rule: at most a sample shorter than the track
    expect(RATE * SECONDS - channels[0].length).toBeLessThanOrEqual(1);
    decoded.push(channels);
  }
  return decoded;
}

describe('stems in the app', () => {
  it(
    'separates a library audio on the GPU into four library audios at its own rate',
    { timeout: 300_000 },
    async () => {
      expect(await StemsService.pickEngine(), 'WebGPU on a GPU').toBe('gpu');
      await separateTones('gpu');
    }
  );

  it(
    'separates a library audio on the CPU into four library audios that add up to it',
    { timeout: 300_000 },
    async () => {
      const stems = await separateTones('cpu');
      const mix = await new OfflineAudioContext(2, 1, RATE).decodeAudioData(
        await toneFile().arrayBuffer()
      );
      const left = mix.getChannelData(0);
      // HT Demucs' stems add up to the mix, nearly: a stem or channel read in the wrong place
      // would not
      let error = 0;
      let energy = 0;
      for (let index = 0; index < stems[0][0].length; index++) {
        const sum = stems.reduce((total, stem) => total + stem[0][index], 0);
        error += (sum - left[index]) ** 2;
        energy += left[index] ** 2;
      }
      console.log(`CPU stems: remix error ${(10 * Math.log10(error / energy)).toFixed(1)} dB`);
      expect(error / energy).toBeLessThan(0.01);
    }
  );
});
