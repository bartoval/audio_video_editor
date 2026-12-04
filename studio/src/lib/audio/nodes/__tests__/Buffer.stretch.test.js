import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../AudioProcessor', () => ({ default: { stretch: vi.fn() } }));
vi.mock('../../BufferCache', () => ({
  default: { addRef: vi.fn(), get: vi.fn(), set: vi.fn(), release: vi.fn() }
}));
vi.mock('../../utils/BufferUtils', () => ({
  crop: vi.fn((buffer, start, end) => ({
    ...buffer,
    croppedFrom: start,
    croppedTo: end,
    duration: end - start
  }))
}));

import AudioProcessor from '../../AudioProcessor';
import BufferCache from '../../BufferCache';
import { renderId } from '../../renderId';
import Buffer from '../Buffer';

/** A promise we resolve by hand, to finish renders in any order */
const deferred = () => {
  let resolve;
  const promise = new Promise(r => (resolve = r));

  return { promise, resolve };
};

const SONG = { duration: 30, label: 'song file' };
const REGION = { croppedFrom: 2, croppedTo: 6 };
const STORED_ID = renderId({ audioId: 'song', start: 2, end: 6, stretch: 1.5, pitch: 0 });

/** Files on this device by id, and the renders stored meanwhile */
const createLoader = (files = { song: SONG }) => ({
  loadFromCache: vi.fn(async id => files[id] ?? null),
  saveRender: vi.fn(async (id, buffer) => (files[id] = buffer))
});

const rendered = (label, duration) => ({ buffer: { label, duration }, duration });

describe('Buffer', () => {
  let loader;

  beforeEach(() => {
    vi.clearAllMocks();
    BufferCache.get.mockReturnValue(null);
    loader = createLoader();
  });

  const createBuffer = (fields = {}) =>
    new Buffer({ idTrack: 'song', sourceStart: 2, sourceEnd: 6, loader, ...fields });

  it('plays the region of the library audio', async () => {
    const buffer = createBuffer();

    await expect(buffer.get()).resolves.toMatchObject(REGION);
    expect(buffer.getDuration()).toBe(4);
    expect(AudioProcessor.stretch).not.toHaveBeenCalled();
  });

  it('stretches the region read alone from the conformed copy, without loading the whole file', async () => {
    AudioProcessor.stretch.mockResolvedValueOnce(rendered('at 1.5', 6));
    const region = { label: 'region read alone', duration: 4 };
    loader.loadRegion = vi.fn(async () => region);

    await expect(createBuffer({ stretchFactor: 1.5 }).get()).resolves.toEqual({
      label: 'at 1.5',
      duration: 6
    });
    expect(loader.loadRegion).toHaveBeenCalledWith('song', 2, 6);
    expect(AudioProcessor.stretch).toHaveBeenCalledWith(region, 1.5, 0);
    expect(loader.loadFromCache).not.toHaveBeenCalledWith('song');
  });

  it('cuts the region from the whole file when it cannot be read alone', async () => {
    AudioProcessor.stretch.mockResolvedValueOnce(rendered('at 1.5', 6));
    loader.loadRegion = vi.fn(async () => null);

    await createBuffer({ stretchFactor: 1.5 }).get();

    expect(AudioProcessor.stretch).toHaveBeenCalledWith(expect.objectContaining(REGION), 1.5, 0);
  });

  it('renders a stretched region once and stores the render under its id', async () => {
    AudioProcessor.stretch.mockResolvedValueOnce(rendered('at 1.5', 6));

    const buffer = createBuffer({ stretchFactor: 1.5 });

    await expect(buffer.get()).resolves.toEqual({ label: 'at 1.5', duration: 6 });
    expect(AudioProcessor.stretch).toHaveBeenCalledWith(expect.objectContaining(REGION), 1.5, 0);
    await vi.waitFor(() =>
      expect(loader.saveRender).toHaveBeenCalledWith(STORED_ID, { label: 'at 1.5', duration: 6 })
    );
  });

  it('plays a stored render without rendering again', async () => {
    loader = createLoader({ song: SONG, [STORED_ID]: { label: 'stored', duration: 6 } });

    const buffer = createBuffer({ stretchFactor: 1.5 });

    await expect(buffer.get()).resolves.toEqual({ label: 'stored', duration: 6 });
    expect(AudioProcessor.stretch).not.toHaveBeenCalled();
    expect(loader.loadFromCache).not.toHaveBeenCalledWith('song');
  });

  it('renders every new stretch from the region, never from an earlier render', async () => {
    AudioProcessor.stretch
      .mockResolvedValueOnce(rendered('at 1.5', 6))
      .mockResolvedValueOnce(rendered('at 1.2', 4.8));
    const buffer = createBuffer();

    await buffer.stretch(1.5);
    await buffer.stretch(1.2, 3);

    expect(AudioProcessor.stretch).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining(REGION),
      1.5,
      0
    );
    expect(AudioProcessor.stretch).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining(REGION),
      1.2,
      3
    );
  });

  it('finds the render of a stretch made before (undo) instead of rendering it again', async () => {
    AudioProcessor.stretch.mockResolvedValueOnce(rendered('at 1.5', 6));
    const buffer = createBuffer();
    await buffer.stretch(1.5);
    await vi.waitFor(() => expect(loader.saveRender).toHaveBeenCalled());

    await buffer.stretch(1);
    await buffer.stretch(1.5);

    expect(AudioProcessor.stretch).toHaveBeenCalledTimes(1);
    await expect(buffer.get()).resolves.toEqual({ label: 'at 1.5', duration: 6 });
  });

  it('goes back to the region itself at 1x and no pitch, without processing it', async () => {
    AudioProcessor.stretch.mockResolvedValueOnce(rendered('pitched', 4));
    const buffer = createBuffer();
    await buffer.stretch(1, 3);

    await expect(buffer.stretch(1, 0)).resolves.toBe(true);

    expect(AudioProcessor.stretch).toHaveBeenCalledTimes(1);
    await expect(buffer.get()).resolves.toMatchObject(REGION);
  });

  it('keeps the latest request when an older one finishes last', async () => {
    const slow = deferred();
    const fast = deferred();
    AudioProcessor.stretch.mockReturnValueOnce(slow.promise).mockReturnValueOnce(fast.promise);
    const buffer = createBuffer();

    const first = buffer.stretch(0.9);
    const second = buffer.stretch(0.67);
    await vi.waitFor(() => expect(AudioProcessor.stretch).toHaveBeenCalledTimes(2));

    fast.resolve(rendered('at 0.67', 2.68));
    await expect(second).resolves.toBe(true);
    slow.resolve(rendered('at 0.9', 3.6));
    await expect(first).resolves.toBe(false);

    await expect(buffer.get()).resolves.toEqual({ label: 'at 0.67', duration: 2.68 });
    expect(buffer.duration).toBe(2.68);
  });

  it('lets the cache evict the files it used once released', async () => {
    const buffer = createBuffer();
    await buffer.get();

    buffer.release();

    expect(BufferCache.release).toHaveBeenCalledWith('song');
  });
});
