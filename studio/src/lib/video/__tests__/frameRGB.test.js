import { describe, it, expect } from 'vitest';
import { createFrameReader } from '../frameRGB';

/**
 * A decoded frame of one color, as WebCodecs gives it: planes copied out with copyTo
 * @param {string} format
 * @param {number[][]} planes - bytes of each plane
 * @param {{ width?: number, height?: number, strides: number[], colorSpace?: object }} options
 */
const frameOf = (format, planes, { width = 4, height = 2, strides, colorSpace = {} }) => {
  const sizes = planes.map(plane => plane.length);
  const offsets = sizes.map((_, index) => sizes.slice(0, index).reduce((a, b) => a + b, 0));
  const bytes = Uint8Array.from(planes.flat());

  return {
    format,
    colorSpace,
    visibleRect: { width, height },
    allocationSize: () => bytes.length,
    copyTo: async destination => {
      destination.set(bytes);
      return offsets.map((offset, index) => ({ offset, stride: strides[index] }));
    }
  };
};

const fill = (count, value) => Array.from({ length: count }, () => value);
const first = rgb => Array.from(rgb.slice(0, 3));
/** The YUV of a color is rounded already: back in RGB it can be one step off */
const expectColor = (rgb, color) =>
  color.forEach((value, channel) => expect(Math.abs(rgb[channel] - value)).toBeLessThanOrEqual(1));

describe('createFrameReader', () => {
  it('converts I420 with the BT.601 limited-range matrix by default, as ffmpeg', async () => {
    // Red in BT.601 limited range: Y 81, U 90, V 240
    const frame = frameOf('I420', [fill(8, 81), fill(2, 90), fill(2, 240)], { strides: [4, 2, 2] });

    const rgb = await createFrameReader().read(frame);

    expect(rgb.length).toBe(4 * 2 * 3);
    expectColor(rgb, [255, 0, 0]);
  });

  it('uses BT.709 and full range when the frame says so', async () => {
    const gray = frameOf('I420', [fill(8, 128), fill(2, 128), fill(2, 128)], {
      strides: [4, 2, 2],
      colorSpace: { matrix: 'bt709', fullRange: true }
    });
    // Blue in BT.709 limited range: Y 32, U 240, V 118
    const blue = frameOf('I420', [fill(8, 32), fill(2, 240), fill(2, 118)], {
      strides: [4, 2, 2],
      colorSpace: { matrix: 'bt709' }
    });
    const reader = createFrameReader();

    expect(first(await reader.read(gray))).toEqual([128, 128, 128]);
    expectColor(await reader.read(blue), [0, 0, 255]);
  });

  it('reads NV12, whose U and V share a plane', async () => {
    const frame = frameOf('NV12', [fill(8, 81), [90, 240, 90, 240]], { strides: [4, 4] });

    expectColor(await createFrameReader().read(frame), [255, 0, 0]);
  });

  it('reads BGRA in the right byte order', async () => {
    const frame = frameOf('BGRA', [fill(8, [10, 20, 30, 255]).flat()], { strides: [16] });

    expect(first(await createFrameReader().read(frame))).toEqual([30, 20, 10]);
  });
});
