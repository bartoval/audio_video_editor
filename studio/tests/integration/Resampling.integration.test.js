/**
 * How the browser resamples a source decoded at the project rate (ADR 015): tones written at
 * 44.1 kHz, decoded by the engine's `decode()` at 48 kHz. Reports THD+N per tone and the level
 * of the image an upsampler leaves above 22.05 kHz (a tone at f comes back at 44.1 kHz − f,
 * folded below 24 kHz). The numbers go to .visual/measures/resampling.json; the checks are loose,
 * the numbers decide whether we need a resampler of our own. The stems' resampler (julius'
 * windowed sinc, ADR 011) is measured on the same tones, as a candidate for `decode()`.
 */
import { describe, it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { decode, PROJECT_RATE } from '../../src/lib/audio/engine';
import { createResampler } from '../../src/lib/stems/resample';
import { db, powerAround, powerSpectrum, totalPower } from './signal';

const SOURCE_RATE = 44100;
const SECONDS = 2;
const TONES = [100, 1000, 5000, 10000, 15000, 18000, 20000];

/** A mono 32-bit float WAV of a sine at −6 dBFS */
const toneWav = frequency => {
  const frames = SOURCE_RATE * SECONDS;
  const bytes = new ArrayBuffer(44 + frames * 4);
  const view = new DataView(bytes);
  const text = (at, value) =>
    [...value].forEach((char, index) => view.setUint8(at + index, char.charCodeAt(0)));
  text(0, 'RIFF');
  view.setUint32(4, 36 + frames * 4, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 3, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, SOURCE_RATE, true);
  view.setUint32(28, SOURCE_RATE * 4, true);
  view.setUint16(32, 4, true);
  view.setUint16(34, 32, true);
  text(36, 'data');
  view.setUint32(40, frames * 4, true);
  const samples = new Float32Array(bytes, 44);
  for (let i = 0; i < frames; i++)
    samples[i] = 0.5 * Math.sin((2 * Math.PI * frequency * i) / SOURCE_RATE);
  return new Blob([bytes], { type: 'audio/wav' });
};

/** THD+N and the image of a tone resampled to the project rate */
const measureTone = (frequency, samples) => {
  // Half a second in, away from the edges
  const power = powerSpectrum(samples, { start: PROJECT_RATE / 2, length: 32768 });
  const tone = powerAround(power, frequency, PROJECT_RATE);
  const image = SOURCE_RATE - frequency;
  const imageAt = image > PROJECT_RATE / 2 ? PROJECT_RATE - image : image;
  return {
    frequency,
    thdN: db((totalPower(power) - tone) / tone),
    image:
      imageAt < PROJECT_RATE / 2 - 50 ? db(powerAround(power, imageAt, PROJECT_RATE) / tone) : null,
    imageAt
  };
};

const sine = frequency =>
  Float32Array.from(
    { length: SOURCE_RATE * SECONDS },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * frequency * i) / SOURCE_RATE)
  );

describe('resampling a 44.1 kHz source to 48 kHz', () => {
  it("measures the browser's decoder and the stems' resampler, tone by tone", async () => {
    const browser = [];
    const julius = [];
    const resampler = createResampler(SOURCE_RATE, PROJECT_RATE);

    for (const frequency of TONES) {
      const decoded = await decode(toneWav(frequency));
      expect(decoded.sampleRate).toBe(PROJECT_RATE);
      browser.push(measureTone(frequency, decoded.getChannelData(0)));
      julius.push(measureTone(frequency, resampler.run(sine(frequency))));
    }

    await commands.writeFile(
      '.visual/measures/resampling.json',
      JSON.stringify({ browser, julius }, null, 2)
    );
    // Loose: a resampler worse than this would be broken, not just mediocre
    [...browser, ...julius].forEach(({ thdN }) => expect(thdN).toBeLessThan(-40));
  });
});
