import { describe, it, expect } from 'vitest';
import { bandResponse, bandSections } from '../../src/lib/audio/eq';

const RATE = 48000;
const FREQUENCIES = [20, 60, 150, 400, 1000, 2500, 6000, 12000, 18000];

describe('EQ in the browser', () => {
  it("draws the curve the browser's filters play", () => {
    const context = new OfflineAudioContext({ length: 1, sampleRate: RATE });
    const bands = [
      { type: 'highpass', frequency: 80, gain: 0, q: 0.71, on: true },
      { type: 'lowshelf', frequency: 120, gain: 5, q: 1, on: true },
      { type: 'peaking', frequency: 900, gain: -7, q: 2.5, on: true },
      { type: 'highshelf', frequency: 7000, gain: 4, q: 1, on: true },
      { type: 'lowpass', frequency: 12000, gain: 0, q: 3, on: true }
    ];

    for (const band of bands) {
      const filter = context.createBiquadFilter();
      filter.type = band.type;
      filter.frequency.value = band.frequency;
      filter.gain.value = band.gain;
      // Web Audio takes the Q of cuts in dB
      filter.Q.value =
        band.type === 'highpass' || band.type === 'lowpass' ? 20 * Math.log10(band.q) : band.q;
      const magnitude = new Float32Array(FREQUENCIES.length);
      filter.getFrequencyResponse(
        new Float32Array(FREQUENCIES),
        magnitude,
        new Float32Array(FREQUENCIES.length)
      );
      const browser = Array.from(magnitude, value => 20 * Math.log10(value));

      bandResponse(band, FREQUENCIES, RATE).forEach((db, index) =>
        expect(db, `${band.type} at ${FREQUENCIES[index]} Hz`).toBeCloseTo(browser[index], 1)
      );
    }
  });

  it('draws a steep cut as its filters in a row play it', () => {
    const context = new OfflineAudioContext({ length: 1, sampleRate: RATE });
    const cut = { type: 'lowpass', frequency: 3000, gain: 0, q: 1.4, on: true, slope: 48 };
    const browser = FREQUENCIES.map(() => 0);

    for (const section of bandSections(cut)) {
      const filter = context.createBiquadFilter();
      filter.type = section.type;
      filter.frequency.value = section.frequency;
      filter.Q.value = 20 * Math.log10(section.q);
      const magnitude = new Float32Array(FREQUENCIES.length);
      filter.getFrequencyResponse(
        new Float32Array(FREQUENCIES),
        magnitude,
        new Float32Array(FREQUENCIES.length)
      );
      magnitude.forEach((value, index) => (browser[index] += 20 * Math.log10(value)));
    }

    bandResponse(cut, FREQUENCIES, RATE).forEach((db, index) =>
      expect(db, `at ${FREQUENCIES[index]} Hz`).toBeCloseTo(browser[index], 1)
    );
  });
});
