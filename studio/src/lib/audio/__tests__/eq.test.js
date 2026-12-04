import { describe, it, expect, vi } from 'vitest';
import { bandResponse, bandSections, createEqChain, eqResponse } from '../eq';
import { createEq } from '../../../project/eq';

const RATE = 48000;
const band = fields => ({ type: 'peaking', frequency: 1000, gain: 0, q: 1, on: true, ...fields });

describe('EQ curve', () => {
  it('lifts a peak by its gain at its frequency, and leaves far ones alone', () => {
    const [center, far] = bandResponse(band({ gain: 6 }), [1000, 20], RATE);

    expect(center).toBeCloseTo(6, 6);
    expect(Math.abs(far)).toBeLessThan(0.05);
  });

  it('moves a shelf by its gain on its side, by half at its frequency', () => {
    const [low, corner, high] = bandResponse(
      band({ type: 'lowshelf', frequency: 200, gain: -12 }),
      [20, 200, 15000],
      RATE
    );

    expect(low).toBeCloseTo(-12, 0);
    expect(corner).toBeCloseTo(-6, 1);
    expect(Math.abs(high)).toBeLessThan(0.05);
  });

  it('cuts 3 dB at the frequency of a cut without resonance', () => {
    const [pass, corner, stop] = bandResponse(
      band({ type: 'lowpass', frequency: 1000, q: Math.SQRT1_2 }),
      [50, 1000, 10000],
      RATE
    );

    expect(Math.abs(pass)).toBeLessThan(0.05);
    expect(corner).toBeCloseTo(-3.01, 1);
    expect(stop).toBeLessThan(-35);
  });

  it('makes a steeper cut of more filters, Butterworth: -3 dB at its frequency', () => {
    const cut = slope => band({ type: 'highpass', frequency: 1000, q: Math.SQRT1_2, slope });

    expect(bandSections(cut(12)).map(section => section.q.toFixed(3))).toEqual(['0.707']);
    expect(bandSections(cut(24)).map(section => section.q.toFixed(3))).toEqual(['0.541', '1.307']);
    expect(bandSections(cut(48)).map(section => section.q.toFixed(3))).toEqual([
      '0.510',
      '0.601',
      '0.900',
      '2.563'
    ]);

    for (const slope of [12, 24, 48]) {
      const [corner, octaveBelow, pass] = bandResponse(cut(slope), [1000, 500, 8000], RATE);
      expect(corner, `${slope} dB/oct at its frequency`).toBeCloseTo(-3.01, 1);
      // A slope reaches its full steepness an octave or so past the corner
      expect(octaveBelow, `${slope} dB/oct an octave below`).toBeLessThan(-slope + 6);
      expect(Math.abs(pass)).toBeLessThan(0.1);
    }
  });

  it('puts the resonance of a steep cut on its sharpest filter', () => {
    const [flat, resonant] = [Math.SQRT1_2, 2].map(q =>
      bandSections(band({ type: 'lowpass', q, slope: 24 }))
    );

    expect(resonant[0].q).toBe(flat[0].q);
    expect(resonant[1].q).toBeCloseTo((flat[1].q * 2) / Math.SQRT1_2, 6);
  });

  it('cuts a notch deep at its frequency, and leaves far ones alone', () => {
    const [center, far] = bandResponse(band({ type: 'notch', q: 4 }), [1000, 100], RATE);

    expect(center).toBeLessThan(-60);
    expect(Math.abs(far)).toBeLessThan(0.1);
  });

  it('adds up the bands that are on, and is flat when bypassed', () => {
    const eq = createEq();
    eq.bands[1] = { ...eq.bands[1], gain: 6 };
    eq.bands[2] = { ...eq.bands[2], gain: -6, on: false };

    expect(eqResponse(eq, [400])[0]).toBeCloseTo(6, 1);
    expect(eqResponse({ ...eq, on: false }, [400, 2500])).toEqual([0, 0]);
    expect(eqResponse(null, [400])).toEqual([0]);
  });
});

/** A context that records how the chain is wired; its analyser hears a level per bin */
const fakeContext = (level = bin => -bin) => {
  const node = name => ({
    name,
    to: [],
    connect(target) {
      this.to.push(target);
    },
    disconnect(target) {
      this.to = target ? this.to.filter(node => node !== target) : [];
    }
  });
  const param = () => ({ value: 0, setTargetAtTime() {} });
  const analysers = [];
  return {
    analysers,
    sampleRate: 48000,
    currentTime: 0,
    createGain: () => node('gain'),
    createBiquadFilter: () => ({
      ...node('filter'),
      type: '',
      frequency: param(),
      gain: param(),
      Q: param()
    }),
    createAnalyser: () => {
      const analyser = {
        ...node('analyser'),
        fftSize: 0,
        get frequencyBinCount() {
          return this.fftSize / 2;
        },
        getFloatFrequencyData(levels) {
          levels.forEach((_, i) => (levels[i] = level(i)));
        }
      };
      analysers.push(analyser);
      return analyser;
    }
  };
};

/** The nodes from the input to the output, by type */
const path = chain => {
  const names = [];
  let node = chain.input.to[0];
  while (node && node !== chain.output) {
    names.push(node.type);
    node = node.to[0];
  }
  return names;
};

describe('EQ chain', () => {
  it('plays the bands that are on, in order, and nothing in between when bypassed', () => {
    const chain = createEqChain(fakeContext());
    const eq = createEq();
    eq.bands[1] = { ...eq.bands[1], on: false };

    chain.set(eq);
    expect(path(chain)).toEqual(['lowshelf', 'peaking', 'highshelf']);

    chain.set({ ...eq, on: false });
    expect(path(chain)).toEqual([]);
    expect(chain.input.to[0]).toBe(chain.output);
  });

  it('plays only the frequencies around a band while listened to, then the EQ again', () => {
    const chain = createEqChain(fakeContext());
    chain.set(createEq());

    chain.listen(createEq().bands[1]);
    expect(path(chain)).toEqual(['bandpass']);

    chain.listen(null);
    expect(path(chain)).toEqual(['lowshelf', 'peaking', 'peaking', 'highshelf']);
  });

  it('makes an analyser only while the spectrum is read, and lets it go a second after', () => {
    vi.useFakeTimers();
    const context = fakeContext();
    const chain = createEqChain(context);
    chain.set(createEq());
    expect(context.analysers).toHaveLength(0);

    chain.spectrum([1000]);
    chain.spectrum([1000]);
    expect(context.analysers).toHaveLength(1);
    expect(chain.output.to).toContain(context.analysers[0]);

    vi.advanceTimersByTime(999);
    chain.spectrum([1000]);
    vi.advanceTimersByTime(999);
    expect(chain.output.to).toContain(context.analysers[0]);

    vi.advanceTimersByTime(1);
    expect(chain.output.to).not.toContain(context.analysers[0]);

    chain.spectrum([1000]);
    expect(context.analysers).toHaveLength(2);
    vi.useRealTimers();
  });

  it('reads the level around each frequency, a sixth of an octave wide', () => {
    // 4096 samples at 48 kHz: 11.72 Hz a bin. All quiet but one loud bin near 1 kHz (bin 85)
    const chain = createEqChain(fakeContext(bin => (bin === 85 ? -20 : -100)));
    const [low, around, high] = chain.spectrum([100, 1000, 30000]);

    expect(low).toBeCloseTo(-100, 6);
    // 1000 Hz ± a twelfth of an octave: bins 81 to 90, the loud one a tenth of their power
    expect(around).toBeCloseTo(10 * Math.log10((10 ** -2 + 9 * 10 ** -10) / 10), 3);
    expect(high).toBeCloseTo(-100, 6);
  });
});
