import { describe, it, expect } from 'vitest';
import {
  bufferToColumns,
  canDrawAt,
  computePeaks,
  computePeaksFromBuffer,
  peaksToColumns
} from '../peaks';

/** Minimal AudioBuffer stand-in */
const fakeBuffer = (channels, sampleRate = 100) => ({
  length: channels[0].length,
  sampleRate,
  numberOfChannels: channels.length,
  getChannelData: c => channels[c]
});

describe('computePeaks', () => {
  it('keeps max then min per bucket, one channel after the other', () => {
    const left = new Float32Array([0.1, 0.5, -0.2, 0.3, 0.0, -0.9]);
    const right = new Float32Array([0.7, -0.1, 0.0, -0.4, 0.2, 0.1]);

    const peaks = computePeaks([left, right], 6, 100, 2);

    expect(peaks).toMatchObject({ sampleRate: 100, length: 6, bucket: 2, channels: 2 });
    // buckets: [0,1] [2,3] [4,5] of the left channel, then of the right one
    expect(Array.from(peaks.data).map(v => +v.toFixed(1))).toEqual([
      0.5, 0, 0.3, -0.2, 0, -0.9, 0.7, -0.1, 0, -0.4, 0.2, 0
    ]);
  });

  it('summarizes a shorter last bucket', () => {
    const peaks = computePeaks([new Float32Array([0.2, -0.2, 0.9])], 3, 100, 2);

    expect(peaks.data.length).toBe(4);
    expect(peaks.data[2]).toBeCloseTo(0.9);
    expect(peaks.data[3]).toBe(0);
  });
});

describe('computePeaksFromBuffer', () => {
  it('gives the same peaks as the synchronous version across many slices', async () => {
    const frames = 8192 * 3 + 5; // more than one slice with bucket 1
    const channel = new Float32Array(frames).map((_, i) => Math.sin(i / 7));

    const sliced = await computePeaksFromBuffer(fakeBuffer([channel]), 1);
    const direct = computePeaks([channel], frames, 100, 1);

    expect(sliced.data).toEqual(direct.data);
  });
});

describe('canDrawAt', () => {
  const peaks = { sampleRate: 48000, length: 0, bucket: 256, data: new Float32Array() };

  it('accepts zooms where a pixel covers at least one bucket', () => {
    expect(canDrawAt(peaks, 0.1)).toBe(true);
    expect(canDrawAt(peaks, 256 / 48000)).toBe(true);
  });

  it('rejects deeper zooms, which need the decoded audio', () => {
    expect(canDrawAt(peaks, 0.001)).toBe(false);
  });
});

describe('peaksToColumns', () => {
  // 4 buckets of 2 frames at 4 frames/s: 2s of audio, left channel louder
  const peaks = {
    sampleRate: 4,
    length: 8,
    bucket: 2,
    channels: 2,
    data: new Float32Array([
      0.1, -0.1, 0.2, -0.2, 0.3, -0.3, 0.4, -0.4, 0.05, -0.05, 0.1, -0.1, 0.15, -0.15, 0.2, -0.6
    ])
  };
  const round = columns => [...columns].map(v => +v.toFixed(2));

  it('merges the channels and the buckets of each column', () => {
    expect(round(peaksToColumns(peaks, { columns: 2 }))).toEqual([0.2, -0.2, 0.4, -0.6]);
  });

  it('reads only the requested time range', () => {
    expect(round(peaksToColumns(peaks, { columns: 1, start: 1, end: 1.5 }))).toEqual([0.3, -0.3]);
  });
});

describe('bufferToColumns', () => {
  const buffer = {
    ...fakeBuffer([new Float32Array([0.5, -0.25, 0.1, 0.2]), new Float32Array([0, 0, -0.6, 0])], 4),
    duration: 1
  };

  it('takes min and max over all channels', () => {
    expect([...bufferToColumns(buffer, { columns: 2 })].map(v => +v.toFixed(2))).toEqual([
      0.5, -0.25, 0.2, -0.6
    ]);
  });

  it('follows single samples when columns are finer than frames', () => {
    const mono = { ...fakeBuffer([new Float32Array([0.5, -0.25, 0.1, 0.2])], 4), duration: 1 };

    // 0.5s over 4 columns: half a frame each, so two columns per sample
    expect([...bufferToColumns(mono, { columns: 4, start: 0, end: 0.5 })]).toEqual([
      0.5, 0.5, 0.5, 0.5, -0.25, -0.25, -0.25, -0.25
    ]);
  });
});
