import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHash } from 'node:crypto';
import { isModelStored, loadModel, removeModel } from '../model';

/** An origin private file system in memory: one folder level, files as bytes. */
function fakeStorage() {
  const folders = new Map();
  const directory = files => ({
    getFileHandle: async (name, { create } = {}) => {
      if (!files.has(name) && !create) throw new DOMException('missing', 'NotFoundError');
      return {
        getFile: async () => new Blob([files.get(name) ?? new Uint8Array(0)]),
        createWritable: async () => {
          const parts = [];
          return {
            write: async data => parts.push(new Uint8Array(data)),
            close: async () => files.set(name, new Uint8Array(await new Blob(parts).arrayBuffer()))
          };
        }
      };
    },
    removeEntry: async name => files.delete(name)
  });
  return {
    folders,
    getDirectory: async () => ({
      getDirectoryHandle: async (name, { create } = {}) => {
        if (!folders.has(name)) {
          if (!create) throw new DOMException('missing', 'NotFoundError');
          folders.set(name, new Map());
        }
        return directory(folders.get(name));
      }
    })
  };
}

const bytes = Uint8Array.from({ length: 5000 }, (_, index) => index % 251);
const model = {
  name: 'test-model',
  bytes: bytes.length,
  sha256: createHash('sha256').update(bytes).digest('hex')
};

/** A response that streams `data` in small pieces. */
const streamed = data =>
  new Response(
    new ReadableStream({
      start(controller) {
        for (let start = 0; start < data.length; start += 1024) {
          controller.enqueue(data.slice(start, start + 1024));
        }
        controller.close();
      }
    })
  );

describe('model', () => {
  let storage;
  let fetchMock;

  beforeEach(() => {
    storage = fakeStorage();
    vi.stubGlobal('navigator', { storage });
    fetchMock = vi.fn(async () => streamed(bytes));
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => vi.unstubAllGlobals());

  it('downloads once with progress, then loads from this device', async () => {
    const progress = [];
    expect(await isModelStored(model)).toBe(false);

    const first = await loadModel('/weights.bin', {
      model,
      onProgress: received => progress.push(received)
    });
    expect(new Uint8Array(first)).toEqual(bytes);
    expect(progress.at(-1)).toBe(bytes.length);
    expect(await isModelStored(model)).toBe(true);

    const second = await loadModel('/weights.bin', { model });
    expect(new Uint8Array(second)).toEqual(bytes);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('refuses a download that does not match, and stores nothing', async () => {
    const corrupted = bytes.slice();
    corrupted[10] ^= 1;
    fetchMock.mockImplementation(async () => streamed(corrupted));
    await expect(loadModel('/weights.bin', { model })).rejects.toThrow('does not match');
    expect(await isModelStored(model)).toBe(false);
  });

  it('refuses an incomplete download', async () => {
    fetchMock.mockImplementation(async () => streamed(bytes.slice(0, 3000)));
    await expect(loadModel('/weights.bin', { model })).rejects.toThrow('incomplete');
  });

  it('downloads again when the stored file was damaged', async () => {
    await loadModel('/weights.bin', { model });
    storage.folders.get('models').get('test-model')[0] ^= 1;
    const loaded = await loadModel('/weights.bin', { model });
    expect(new Uint8Array(loaded)).toEqual(bytes);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('tells a stored model by its size, without reading it', async () => {
    await loadModel('/weights.bin', { model });
    const files = storage.folders.get('models');
    files.set('test-model', files.get('test-model').slice(0, 4000));
    expect(await isModelStored(model)).toBe(false);
  });

  it('removes the stored weights', async () => {
    await loadModel('/weights.bin', { model });
    await removeModel(model);
    expect(await isModelStored(model)).toBe(false);
  });
});
