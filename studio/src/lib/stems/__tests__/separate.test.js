import { describe, it, expect } from 'vitest';
import { BINS } from '../spectrogram';
import { SAMPLE_RATE, STEMS, chunkOffsets, collectStems, separate } from '../separate';

const signal = (seconds, phase) =>
  Float32Array.from(
    { length: Math.round(seconds * SAMPLE_RATE) },
    (_, index) => 0.3 * Math.sin(index * 0.01 + phase) + 0.1 * (Math.random() - 0.5)
  );

/** separate() into whole stems. */
const separateAll = async (channels, runChunk, options = {}) => {
  const { stems, onOutput } = collectStems(channels[0].length, channels.length);
  await separate(channels, runChunk, { ...options, onOutput });
  return stems;
};

/** A "model" that gives every stem the chunk's own spectrum: each stem must come back as the mix. */
const identity = async (spectrum, frames) => {
  const plane = BINS * frames;
  const stems = new Float32Array(16 * plane);
  for (let stem = 0; stem < STEMS.length; stem++) stems.set(spectrum, stem * 4 * plane);
  return stems;
};

const largestDifference = (actual, expected) =>
  actual.reduce((largest, value, index) => Math.max(largest, Math.abs(value - expected[index])), 0);

describe('separate', () => {
  it('chunks, blends and denormalizes back to the input (stereo, last chunk shorter)', async () => {
    const channels = [signal(2.5, 0), signal(2.5, 1)];
    const progress = [];
    const stems = await separateAll(channels, identity, {
      segmentSeconds: 1,
      onProgress: (done, total) => progress.push([done, total])
    });

    expect(stems).toHaveLength(STEMS.length);
    for (const stem of stems) {
      expect(stem).toHaveLength(2);
      stem.forEach((channel, index) => {
        expect(channel).toHaveLength(channels[index].length);
        expect(largestDifference(channel, channels[index])).toBeLessThan(1e-4);
      });
    }
    // 2.5 s in 1 s chunks every 0.5 s
    expect(progress.at(-1)).toEqual([5, 5]);
  });

  it('moves the last chunk back to the end of the track when asked, so chunks keep one length', () => {
    expect(chunkOffsets(25, 10, 5, false)).toEqual([0, 5, 10, 15, 20]);
    expect(chunkOffsets(25, 10, 5, true)).toEqual([0, 5, 10, 15]);
    expect(chunkOffsets(27, 10, 5, true)).toEqual([0, 5, 10, 15, 17]);
    // A track shorter than a chunk is one chunk of its own length
    expect(chunkOffsets(7, 10, 5, true)).toEqual([0]);
  });

  it('blends aligned chunks back to the input', async () => {
    const channels = [signal(2.3, 0), signal(2.3, 2)];
    const lengths = [];
    const stems = await separateAll(
      channels,
      async (spectrum, frames) => {
        lengths.push(frames);
        return identity(spectrum, frames);
      },
      { segmentSeconds: 1, alignLast: true }
    );
    expect(new Set(lengths).size).toBe(1);
    stems[0].forEach((channel, index) =>
      expect(largestDifference(channel, channels[index])).toBeLessThan(1e-4)
    );
  });

  it('streams the stems in order, a stretch at a time, without gaps', async () => {
    const channels = [signal(3.2, 0), signal(3.2, 1)];
    const parts = [];
    await separate(channels, identity, {
      segmentSeconds: 1,
      alignLast: true,
      onOutput: ({ start, stems }) => parts.push({ start, length: stems[0][0].length })
    });
    let next = 0;
    for (const { start, length } of parts) {
      expect(start).toBe(next);
      // At most one stride (0.5 s) per stretch, plus the tail after the last chunk start
      expect(length).toBeLessThanOrEqual(SAMPLE_RATE);
      next = start + length;
    }
    expect(next).toBe(channels[0].length);
  });

  it('never gives the model two chunks at once, even when it answers late', async () => {
    const channels = [signal(3, 0), signal(3, 1)];
    let busy = 0;
    let most = 0;
    const slow = async (spectrum, frames) => {
      busy += 1;
      most = Math.max(most, busy);
      await new Promise(resolve => setTimeout(resolve, 5));
      busy -= 1;
      return identity(spectrum, frames);
    };
    const stems = await separateAll(channels, slow, { segmentSeconds: 1 });
    expect(most).toBe(1);
    expect(largestDifference(stems[1][0], channels[0])).toBeLessThan(1e-4);
  });

  it('stops when its signal is aborted', async () => {
    const controller = new AbortController();
    let runs = 0;
    const stopping = async (spectrum, frames) => {
      runs += 1;
      if (runs === 2) controller.abort();
      return identity(spectrum, frames);
    };
    await expect(
      separateAll([signal(4, 0)], stopping, { segmentSeconds: 1, signal: controller.signal })
    ).rejects.toThrow();
    expect(runs).toBeLessThan(5);
  });

  it('runs mono as stereo and gives mono stems back', async () => {
    const mono = signal(1.5, 0.3);
    const stems = await separateAll([mono], identity, { segmentSeconds: 1 });
    for (const stem of stems) {
      expect(stem).toHaveLength(1);
      expect(largestDifference(stem[0], mono)).toBeLessThan(1e-4);
    }
  });
});

describe('separate, waveforms (HT Demucs)', () => {
  /**
   * A "model" in HT Demucs' form, [1, 2, frames] in and [1, 4, 2, frames] out, that gives stem k
   * the input channels swapped k times: each stem must come back as the mix, its channels
   * swapped the same way.
   */
  const swapping = calls => async (input, frames) => {
    calls?.push({ input: input.slice(), frames });
    const stems = new Float32Array(STEMS.length * 2 * frames);
    for (let stem = 0; stem < STEMS.length; stem++) {
      for (let channel = 0; channel < 2; channel++) {
        const from = (channel + stem) % 2;
        stems.set(
          input.subarray(from * frames, (from + 1) * frames),
          (2 * stem + channel) * frames
        );
      }
    }
    return stems;
  };

  it('gives the model whole segments and reads the stems by stem, then channel', async () => {
    const channels = [signal(2.3, 0), signal(2.3, 2)];
    const calls = [];
    const stems = await separateAll(channels, swapping(calls), {
      segmentSeconds: 1,
      overlap: 0.25,
      alignLast: true,
      input: 'waveform'
    });

    for (const { input, frames } of calls) {
      expect(frames).toBe(SAMPLE_RATE);
      expect(input).toHaveLength(2 * frames);
    }
    stems.forEach((stem, index) =>
      stem.forEach((channel, at) =>
        expect(largestDifference(channel, channels[(at + index) % 2])).toBeLessThan(1e-4)
      )
    );
  });

  it('pads a track shorter than a segment with zeros, and keeps only the track', async () => {
    const channels = [signal(0.4, 0), signal(0.4, 1)];
    const length = channels[0].length;
    const calls = [];
    const stems = await separateAll(channels, swapping(calls), {
      segmentSeconds: 1,
      input: 'waveform'
    });

    expect(calls).toHaveLength(1);
    const [{ input, frames }] = calls;
    expect(frames).toBe(SAMPLE_RATE);
    for (const channel of [0, 1]) {
      expect(
        input.subarray(channel * frames + length, (channel + 1) * frames).every(v => v === 0)
      ).toBe(true);
    }
    expect(stems[0][0]).toHaveLength(length);
    expect(largestDifference(stems[0][1], channels[1])).toBeLessThan(1e-4);
  });
});
