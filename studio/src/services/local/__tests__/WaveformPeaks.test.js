import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const rows = new Map();

vi.mock('../IndexedDB', () => ({
  STORES: { WAVEFORM_PEAKS: 'waveformPeaks' },
  default: {
    getInstance: () => ({
      get: vi.fn(async (_store, key) => rows.get(key)),
      put: vi.fn(async (_store, row) => rows.set(row.key, row)),
      delete: vi.fn(async (_store, key) => rows.delete(key))
    })
  }
}));

import * as WaveformPeaks from '../WaveformPeaks';

const decoded = {
  length: 1024,
  sampleRate: 48000,
  numberOfChannels: 1,
  getChannelData: () => new Float32Array(1024).fill(0.5)
};

describe('WaveformPeaks', () => {
  beforeEach(() => {
    rows.clear();
    WaveformPeaks.clearMemory();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** A conformed copy, as LocalMedia.conformedAudio reads it */
  const conformed = () => ({ sampleRate: 48000, channels: [new Float32Array(1024).fill(0.5)] });

  it('returns null for a file without peaks', async () => {
    await expect(WaveformPeaks.get('ws', 'a.mp3')).resolves.toBeNull();
  });

  it('stores peaks computed from a decoded buffer and reads them back', async () => {
    const peaks = await WaveformPeaks.saveFromBuffer('ws', 'a.mp3', decoded);

    expect(peaks).toMatchObject({ sampleRate: 48000, length: 1024, bucket: 256 });
    expect(rows.get('ws:a.mp3')).toMatchObject({ workspaceUuid: 'ws', id: 'a.mp3' });

    WaveformPeaks.clearMemory();
    const read = await WaveformPeaks.get('ws', 'a.mp3');
    expect(read.data).toEqual(peaks.data);
  });

  it('ignores peaks stored before channels were kept apart, so they are rebuilt', async () => {
    rows.set('ws:old.mp3', {
      key: 'ws:old.mp3',
      sampleRate: 48000,
      length: 1024,
      bucket: 256,
      data: new Float32Array(8)
    });

    await expect(WaveformPeaks.get('ws', 'old.mp3')).resolves.toBeNull();

    const rebuilt = await WaveformPeaks.saveFromBuffer('ws', 'old.mp3', decoded);
    expect(rebuilt.channels).toBe(1);
    expect(rows.get('ws:old.mp3').channels).toBe(1);
  });

  it('reads a conformed copy once, even when asked twice at the same time, without decoding', async () => {
    const readAudio = vi.fn(async () => conformed());

    const [first, second] = await Promise.all([
      WaveformPeaks.ensure('ws', 'a.mp3', readAudio),
      WaveformPeaks.ensure('ws', 'a.mp3', readAudio)
    ]);

    expect(first).toBe(second);
    expect(first).toMatchObject({ sampleRate: 48000, length: 1024, channels: 1 });
    expect(first.data[0]).toBe(0.5);
    expect(readAudio).toHaveBeenCalledTimes(1);
  });

  it('reads nothing when the peaks are already stored', async () => {
    await WaveformPeaks.saveFromBuffer('ws', 'a.mp3', decoded);
    const readAudio = vi.fn(async () => conformed());

    await WaveformPeaks.ensure('ws', 'a.mp3', readAudio);

    expect(readAudio).not.toHaveBeenCalled();
  });

  it('stores the peaks the import made', async () => {
    const made = {
      sampleRate: 48000,
      length: 256,
      bucket: 256,
      channels: 1,
      data: new Float32Array([0.5, -0.5])
    };

    await WaveformPeaks.save('ws', 'b.mp3', made);

    expect(await WaveformPeaks.get('ws', 'b.mp3')).toMatchObject({ length: 256, channels: 1 });
  });

  it('returns null for an audio not moved to its files yet', async () => {
    await expect(WaveformPeaks.ensure('ws', 'missing.mp3', async () => null)).resolves.toBeNull();
  });

  it('forgets the peaks of a deleted file', async () => {
    await WaveformPeaks.saveFromBuffer('ws', 'a.mp3', decoded);

    await WaveformPeaks.remove('ws', 'a.mp3');

    await expect(WaveformPeaks.get('ws', 'a.mp3')).resolves.toBeNull();
  });
});
