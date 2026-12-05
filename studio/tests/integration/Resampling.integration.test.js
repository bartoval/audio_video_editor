/**
 * How the browser resamples a source decoded at the project rate (ADR 015): tones written at
 * 44.1 kHz, decoded by the engine's `decode()` at 48 kHz. Reports THD+N per tone and the level
 * of the image an upsampler leaves above 22.05 kHz (a tone at f comes back at 44.1 kHz − f,
 * folded below 24 kHz). The numbers go to .visual/measures/resampling.json; the checks are loose,
 * the numbers decide whether we need a resampler of our own. The stems' resampler (julius'
 * windowed sinc, ADR 011) is measured on the same tones, as a candidate for `decode()`.
 *
 * The import's resampler (r8brain-free-src, ADR 016) must pass C4 at each source rate: THD+N and
 * images at or below −120 dB and a passband flat within 0.01 dB, for tones up to 20 kHz (up to
 * 90% of the Nyquist of a source that cannot hold 20 kHz); when it downsamples, tones above
 * 24 kHz leave nothing louder than −120 dB. So must it from the project rate to 44.1 kHz, as the
 * export writes a CD's file (ADR 022): tones between 22.05 and 24 kHz leave nothing louder than
 * −120 dB. Its numbers go to .visual/measures/resampling-r8brain.json.
 */
import { describe, it, expect } from 'vitest';
import { commands } from 'vitest/browser';
import { decode, PROJECT_RATE } from '../../src/lib/audio/engine';
import { createResampler } from '../../src/lib/stems/resample';
import { loadResampler } from '../../src/lib/audio/resampler/resampler';
import resamplerUrl from '../../src/lib/audio/resampler/resampler.wasm?url';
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

/** A sine at −6 dBFS, `seconds` long, as float32 at `rate` */
const tone = (frequency, rate, seconds) =>
  Float32Array.from(
    { length: rate * seconds },
    (_, i) => 0.5 * Math.sin((2 * Math.PI * frequency * i) / rate)
  );

/** Half a second in, 65536 frames, 7-term window: leakage below −180 dB within 7 bins */
const spectrumOf = (samples, rate) =>
  powerSpectrum(samples, { start: rate / 2, length: 65536, terms: 7 });
const WIDTH = 12;

/** The power of every bin away from a tone, summed: no subtraction to lose it in */
const powerBeside = (power, frequency, rate) => {
  const center = Math.round((frequency * (power.length - 1) * 2) / rate);
  return power.reduce(
    (sum, value, bin) => (bin > 3 && Math.abs(bin - center) > WIDTH ? sum + value : sum),
    0
  );
};

describe('C4: the import resampler (r8brain-free-src)', () => {
  const TONES = [100, 1000, 5000, 9000, 10000, 14000, 15000, 18000, 20000];
  const results = {};

  // Each source rate to the project's, then the project's to 44.1 kHz as the export writes a
  // CD's file (ADR 022). Downsampling, tones the output cannot hold: those up to 90% of the
  // source's Nyquist, or to 98% where the two rates are as close as 48 and 44.1 kHz
  it.each([
    [22050, PROJECT_RATE, []],
    [32000, PROJECT_RATE, []],
    [44100, PROJECT_RATE, []],
    [88200, PROJECT_RATE, [25000, 30000]],
    [96000, PROJECT_RATE, [25000, 30000, 40000]],
    [PROJECT_RATE, 44100, [22500, 23000, 23500]]
  ])(
    'from %i Hz to %i Hz: THD+N and images at or below −120 dB, flat within 0.01 dB',
    async (from, to, above) => {
      const resampler = await loadResampler(await (await fetch(resamplerUrl)).arrayBuffer());
      const run = input => {
        const stream = resampler.open({ from, to, channels: 1 });
        const head = stream.push([input]);
        const tail = stream.finish();
        stream.close();
        const out = new Float32Array(head.length + tail.length);
        out.set(head);
        out.set(tail, head.length);
        return out;
      };

      // Up to 20 kHz; a source that cannot hold it, up to 90% of its Nyquist
      const top = from / 2 > 20000 ? 20000 : 0.9 * (from / 2);
      const tones = TONES.filter(frequency => frequency <= top).map(frequency => {
        const power = spectrumOf(run(tone(frequency, from, 3)), to);
        const ideal = powerAround(spectrumOf(tone(frequency, to, 3), to), frequency, to, WIDTH);
        const heard = powerAround(power, frequency, to, WIDTH);
        // The image an upsampler leaves: the tone mirrored at the source rate, folded below the
        // output's Nyquist
        const mirrored = Math.abs(from - frequency);
        const imageAt = mirrored > to / 2 ? to - mirrored : mirrored;
        const image =
          from < to && Math.abs(imageAt - frequency) > 200
            ? db(powerAround(power, imageAt, to, WIDTH) / heard)
            : null;
        return {
          frequency,
          thdN: db(powerBeside(power, frequency, to) / heard),
          image,
          gainDb: db(heard / ideal)
        };
      });

      // Downsampling: what a tone the output cannot hold leaves behind, against an in-band tone
      const reference = powerAround(spectrumOf(tone(1000, to, 3), to), 1000, to, WIDTH);
      const left = above.map(frequency => ({
        frequency,
        leftDb: db(totalPower(spectrumOf(run(tone(frequency, from, 3)), to)) / reference)
      }));

      results[`${from}-${to}`] = { tones, above: left };
      await commands.writeFile(
        '.visual/measures/resampling-r8brain.json',
        JSON.stringify(results, null, 2)
      );
      for (const { thdN, image, gainDb } of tones) {
        expect(thdN).toBeLessThanOrEqual(-120);
        if (image !== null) expect(image).toBeLessThanOrEqual(-120);
        expect(Math.abs(gainDb)).toBeLessThanOrEqual(0.01);
      }
      for (const { leftDb } of left) expect(leftDb).toBeLessThanOrEqual(-120);
    },
    60000
  );
});
