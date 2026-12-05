import { describe, it, expect } from 'vitest';
import { PRESETS, invalidFormat, presetOf } from '../presets';
import { reportOf } from '../report';

/** A file's facts, as the export knows them after writing it */
const file = ({
  integrated = -14,
  truePeak = -1.5,
  peak = 0.8,
  clipped = 0,
  preset = 'streaming',
  stem = false
} = {}) => ({
  filename: 'song.wav',
  name: 'song',
  format: { bits: 24, sampleRate: 44100 },
  frames: 44100 * 3,
  loudness: { integrated, range: 6, truePeak },
  measuredAt: 48000,
  peak,
  clipped,
  preset: presetOf(preset),
  stem
});

describe('the presets', () => {
  it("are ADR 022's, as data: a format, and what a file must meet", () => {
    expect(
      PRESETS.map(({ id, format, loudness, truePeak }) => ({ id, format, loudness, truePeak }))
    ).toEqual([
      {
        id: 'streaming',
        format: { bits: 24, sampleRate: 48000 },
        loudness: { target: -14, tolerance: 1 },
        truePeak: -1
      },
      { id: 'cd', format: { bits: 16, sampleRate: 44100 }, loudness: null, truePeak: null },
      {
        id: 'broadcast',
        format: { bits: 24, sampleRate: 48000 },
        loudness: { target: -23, tolerance: 0.5 },
        truePeak: -1
      },
      { id: 'archive', format: { bits: 32, sampleRate: 48000 }, loudness: null, truePeak: null },
      { id: 'custom', format: null, loudness: null, truePeak: null }
    ]);
    expect(() => presetOf(/** @type {any} */ ('vinyl'))).toThrow('No export preset "vinyl"');
  });

  it('takes the formats it can write, and says why not another', () => {
    expect(invalidFormat({ bits: 16, sampleRate: 44100 })).toBeNull();
    expect(invalidFormat({ bits: 8, sampleRate: 48000 })).toBe('the bit depth must be 32, 24, 16');
    expect(invalidFormat({ bits: 24, sampleRate: 96000 })).toBe(
      'the sample rate must be 48000 or 44100 Hz'
    );
    expect(invalidFormat(undefined)).not.toBeNull();
  });
});

describe("a file's report", () => {
  it('gives its loudness, peaks and length, in spec', () => {
    expect(reportOf(file())).toEqual({
      filename: 'song.wav',
      name: 'song',
      format: { bits: 24, sampleRate: 44100 },
      frames: 132300,
      seconds: 3,
      integrated: -14,
      range: 6,
      truePeak: -1.5,
      measuredAt: 48000,
      samplePeak: 20 * Math.log10(0.8),
      clipped: 0,
      inSpec: true,
      outOfSpec: []
    });
  });

  it('says why a file is out of spec: too loud, too quiet, true peak over, clipped', () => {
    expect(reportOf(file({ integrated: -12.9 })).outOfSpec).toEqual(['too-loud']);
    expect(reportOf(file({ integrated: -15.1 })).outOfSpec).toEqual(['too-quiet']);
    expect(reportOf(file({ integrated: -Infinity, peak: 0 })).outOfSpec).toEqual(['too-quiet']);
    expect(reportOf(file({ truePeak: -0.9 })).outOfSpec).toEqual(['true-peak-over']);
    expect(reportOf(file({ clipped: 3, peak: 1 })).outOfSpec).toEqual(['clipped']);
    expect(reportOf(file({ integrated: -10, truePeak: 0.4, clipped: 9 }))).toMatchObject({
      inSpec: false,
      outOfSpec: ['too-loud', 'true-peak-over', 'clipped']
    });
  });

  it('reads as shown, to a tenth: at the edge of the tolerance or the ceiling it is in spec', () => {
    expect(reportOf(file({ integrated: -12.96, truePeak: -0.96 })).inSpec).toBe(true);
    expect(reportOf(file({ preset: 'broadcast', integrated: -23.56 })).outOfSpec).toEqual([
      'too-quiet'
    ]);
  });

  it("holds a stem to the true peak and full scale only: the loudness target is the mix's", () => {
    expect(reportOf(file({ integrated: -30, stem: true })).inSpec).toBe(true);
    expect(reportOf(file({ integrated: -30, truePeak: 0, stem: true })).outOfSpec).toEqual([
      'true-peak-over'
    ]);
  });

  it('asks nothing of an Archive or CD file but full scale', () => {
    for (const preset of ['archive', 'cd']) {
      expect(reportOf(file({ preset, integrated: -5, truePeak: 2 })).inSpec).toBe(true);
    }
  });
});
