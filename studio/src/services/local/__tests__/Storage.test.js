import { describe, it, expect, vi, afterEach } from 'vitest';

const stores = vi.hoisted(() => new Map());
vi.mock('../IndexedDB', () => ({
  STORES: {
    LOCAL_MEDIA: 'localMedia',
    WAVEFORM_PEAKS: 'waveformPeaks',
    VIDEO_THUMBS: 'videoThumbs'
  },
  default: {
    getInstance: () => ({
      getAll: async store => stores.get(store) ?? [],
      clear: async store => stores.delete(store)
    })
  }
}));

import { persist, estimate, breakdown, clearThumbnails, clearWaveforms } from '../Storage';

const withStorage = storage => vi.stubGlobal('navigator', { storage });

describe('Storage', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('does not ask again when the data is already persisted', async () => {
    const api = { persisted: vi.fn(async () => true), persist: vi.fn(async () => true) };
    withStorage(api);

    expect(await persist()).toBe(true);
    expect(api.persist).not.toHaveBeenCalled();
  });

  it('asks for persistence and reports the answer', async () => {
    withStorage({ persisted: async () => false, persist: async () => false });

    expect(await persist()).toBe(false);
  });

  it('reports not persisted when the browser has no storage API or refuses', async () => {
    withStorage(undefined);
    expect(await persist()).toBe(false);

    withStorage({ persisted: async () => false, persist: () => Promise.reject(new Error('no')) });
    expect(await persist()).toBe(false);
  });

  it('reports usage, quota and persistence', async () => {
    withStorage({
      estimate: async () => ({ usage: 2048, quota: 4096 }),
      persisted: async () => true
    });

    expect(await estimate()).toEqual({ usage: 2048, quota: 4096, persisted: true });
  });

  it('returns null when the browser cannot estimate', async () => {
    withStorage({});
    expect(await estimate()).toBeNull();

    withStorage({ estimate: () => Promise.reject(new Error('no')) });
    expect(await estimate()).toBeNull();
  });

  describe('breakdown', () => {
    afterEach(() => stores.clear());

    it('sums the space of each kind of data: files (blobs or OPFS), renders, peaks, thumbnails and the export', async () => {
      stores.set('localMedia', [
        { kind: 'audio', blob: new Blob(['a'.repeat(100)]) },
        { kind: 'audio', blob: null, deleted: true },
        // Moved to its files (ADR 016): the original and the conformed copy
        { kind: 'audio', media: { originalBytes: 20, conformedBytes: 80 } },
        { kind: 'video', blob: new Blob(['v'.repeat(1000)]) },
        { kind: 'derived', blob: new Blob(['r'.repeat(40)]) },
        { kind: 'derived', media: { originalBytes: null, conformedBytes: 60 } }
      ]);
      stores.set('waveformPeaks', [{ data: [new Float32Array(10), new Int8Array(8)] }]);
      stores.set('videoThumbs', [
        { images: [new Blob(['t'.repeat(30)]), new Blob(['t'.repeat(20)])] }
      ]);
      const exported = { kind: 'file', getFile: async () => new Blob(['e'.repeat(7)]) };
      withStorage({
        getDirectory: async () => ({
          getDirectoryHandle: async () => ({
            values: async function* () {
              yield exported;
            }
          })
        })
      });

      expect(await breakdown()).toEqual({
        audio: 200,
        video: 1000,
        renders: 100,
        waveforms: 48,
        thumbnails: 50,
        exports: 7
      });
    });

    it('counts no export when there is none', async () => {
      withStorage({
        getDirectory: async () => ({ getDirectoryHandle: () => Promise.reject(new Error('none')) })
      });

      expect((await breakdown()).exports).toBe(0);
    });
  });

  it('clears the waveform peaks and the thumbnails, which are made again', async () => {
    stores.set('waveformPeaks', [{}]);
    stores.set('videoThumbs', [{}]);

    await clearWaveforms();
    await clearThumbnails();

    expect(stores.size).toBe(0);
  });
});
