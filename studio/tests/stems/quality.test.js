import { describe, it, expect, inject } from 'vitest';
import { commands } from 'vitest/browser';
import { collectStems } from '../../src/lib/stems/separate';
import { createGpuStemSeparator } from '../../src/lib/stems/stems';
import { fetchWeights } from './fixtures';

// Separates the excerpts prepared by tools/stems/quality.py through the app's path (the two
// workers of stems.js), once per chunking setting
// (STEMS_QUALITY, see vitest.stems.config.js); `quality.py score --results <folder>` grades each.
const SET = inject('stemsSet');
const WEIGHTS = inject('stemsWeights');
// Results of other weights than the default go to folders named after them
const VARIANT = WEIGHTS === '.stems/scnet-large' ? '' : `-${WEIGHTS.split('/').at(-1)}`;
const EXCERPTS = `/${SET}/excerpts`;
const RESULTS = `${SET}/results`; // relative to the project root, for commands.writeFile

/** @type {{ segmentSeconds?: number, overlap?: number, alignLast?: boolean }[]} */
const SETTINGS = inject('stemsQuality') ? JSON.parse(inject('stemsQuality')) : [{}];

/** Results folder of one setting: webgpu for separate()'s defaults. */
const folderOf = ({ segmentSeconds, overlap, alignLast }) =>
  (segmentSeconds === undefined && overlap === undefined && alignLast === undefined
    ? 'webgpu'
    : `webgpu-${segmentSeconds ?? 20}s-${Math.round((overlap ?? 0.5) * 100)}-${alignLast ? 'aligned' : 'shorter'}`) +
  VARIANT;

const PART_BYTES = 16 * 2 ** 20;

/** @param {Uint8Array} bytes */
const base64 = bytes => {
  let binary = '';
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
};

describe('SCNet on WebGPU, whole tracks', () => {
  it('separates every excerpt for the quality gate', { timeout: 14_400_000 }, async () => {
    const separator = createGpuStemSeparator(await fetchWeights(`/${WEIGHTS}`));
    await separator.ready;

    const manifest = await (await fetch(`${EXCERPTS}/manifest.json`)).json();
    for (const setting of SETTINGS) {
      let total = 0;
      for (const { name, channels, samples, sampleRate = 44100 } of manifest) {
        const data = new Float32Array(await (await fetch(`${EXCERPTS}/${name}.f32`)).arrayBuffer());
        const audio = Array.from({ length: channels }, (_, channel) =>
          data.slice(channel * samples, (channel + 1) * samples)
        );
        const start = performance.now();
        const { stems, onOutput } = collectStems(samples, channels);
        // separate()'s defaults (steammeros' chunking) unless the setting says otherwise
        await separator.separate(audio, sampleRate, { alignLast: false, ...setting, onOutput });
        total += performance.now() - start;

        // [stem][channel][sample], as quality.py reads it
        const out = new Float32Array(stems.length * channels * samples);
        stems.forEach((stem, index) =>
          stem.forEach((signal, channel) => out.set(signal, (index * channels + channel) * samples))
        );
        // In parts: one message to the test server must stay small (a track's stems are 300 MB)
        const bytes = new Uint8Array(out.buffer);
        for (let start = 0; start < bytes.length; start += PART_BYTES) {
          await commands.writeFile(
            `${RESULTS}/${folderOf(setting)}/${name}.f32`,
            base64(bytes.subarray(start, start + PART_BYTES)),
            { encoding: 'base64', flag: start === 0 ? 'w' : 'a' }
          );
        }
      }
      console.log(`${folderOf(setting)}: ${Math.round(total)} ms for ${manifest.length} excerpts`);
    }
    separator.destroy();
  });
});
