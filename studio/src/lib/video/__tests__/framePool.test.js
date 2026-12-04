import { describe, it, expect, vi, afterEach } from 'vitest';
import { createFramePool } from '../framePool';

const width = 4;
const height = 2;
/** A gray I420 frame, as WebCodecs gives it */
const grayFrame = () => {
  const bytes = new Uint8Array(width * height * 1.5).fill(128);
  return {
    format: 'I420',
    colorSpace: { fullRange: true },
    visibleRect: { width, height },
    allocationSize: () => bytes.length,
    copyTo: async destination => {
      destination.set(bytes);
      return [
        { offset: 0, stride: width },
        { offset: width * height, stride: width / 2 },
        { offset: width * height * 1.25, stride: width / 2 }
      ];
    },
    close: vi.fn()
  };
};

describe('createFramePool without workers', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('converts on this thread, closes each frame and gives each its own RGB', async () => {
    vi.stubGlobal('Worker', undefined);
    const pool = createFramePool();
    const first = grayFrame();
    const second = grayFrame();

    const [a, b] = await Promise.all([pool.read(first), pool.read(second)]);

    expect(pool.size).toBe(1);
    expect(Array.from(a.slice(0, 3))).toEqual([128, 128, 128]);
    expect(a).not.toBe(b);
    expect(first.close).toHaveBeenCalled();
    expect(second.close).toHaveBeenCalled();
    pool.destroy();
  });
});
