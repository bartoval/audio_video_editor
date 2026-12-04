import { describe, it, expect } from 'vitest';
import { SceneDetector, analysisSize, createResizer, toHSV } from '../scenes';

/** A frame of one color, packed RGB */
const solid = ([red, green, blue], pixels = 16) => {
  const rgb = new Uint8Array(pixels * 3);
  for (let index = 0; index < rgb.length; index += 3) rgb.set([red, green, blue], index);
  return rgb;
};

const hsvOf = rgb => {
  const hsv = new Uint8Array(3);
  toHSV(solid(rgb, 1), hsv);
  return Array.from(hsv);
};

/** Frames at which the detector reports cuts */
const cutsOf = (frames, options) => {
  const detector = new SceneDetector(options);
  return frames.flatMap(frame => (detector.add(frame) ? [detector.cut] : []));
};

const RED = solid([255, 0, 0]);
const BLUE = solid([0, 0, 255]);
const repeat = (frame, count) => Array.from({ length: count }, () => frame);

describe('analysisSize', () => {
  it('shrinks wide frames to about 256 pixels, keeping the shape', () => {
    expect(analysisSize(1920, 1080)).toEqual({ width: 256, height: 144 });
    expect(analysisSize(640, 360)).toEqual({ width: 256, height: 144 });
    expect(analysisSize(1280, 534)).toEqual({ width: 256, height: 107 });
  });

  it('keeps frames that are small already', () => {
    expect(analysisSize(200, 100)).toEqual({ width: 200, height: 100 });
  });
});

describe('createResizer', () => {
  it('samples two source pixels per output pixel and position', () => {
    const resizer = createResizer(512, 288);

    expect(resizer).toMatchObject({ width: 256, height: 144 });
    expect(Array.from(resizer.columns.slice(0, 4))).toEqual([0, 1, 2, 3]);
    expect(Array.from(resizer.rows.slice(-2))).toEqual([286, 287]);
  });

  it('blends the sampled pixels at half the size into their average', () => {
    const resizer = createResizer(512, 288);
    const samples = new Uint8Array(resizer.columns.length * resizer.rows.length * 3);
    // Columns alternate 0 and 200 in red, rows alternate 0 and 100 in green
    for (let row = 0; row < resizer.rows.length; row++) {
      for (let column = 0; column < resizer.columns.length; column++) {
        const index = (row * resizer.columns.length + column) * 3;
        samples[index] = column % 2 ? 200 : 0;
        samples[index + 1] = row % 2 ? 100 : 0;
      }
    }

    const shrunk = resizer.resize(samples);

    expect(Array.from(shrunk.slice(0, 3))).toEqual([100, 50, 0]);
    expect(shrunk.length).toBe(256 * 144 * 3);
  });

  it('keeps a small frame as it is', () => {
    const source = [
      [10, 20, 30],
      [40, 50, 60]
    ];
    const resizer = createResizer(2, 1);
    // The pixels at the sampled positions, as the frame reader takes them (one source row)
    const samples = Uint8Array.from(
      Array.from(resizer.rows).flatMap(() => Array.from(resizer.columns).flatMap(x => source[x]))
    );

    expect(Array.from(resizer.resize(samples))).toEqual([10, 20, 30, 40, 50, 60]);
  });
});

describe('toHSV', () => {
  it('gives the values of OpenCV: hue 0-179, saturation and value 0-255', () => {
    expect(hsvOf([255, 0, 0])).toEqual([0, 255, 255]);
    expect(hsvOf([0, 255, 0])).toEqual([60, 255, 255]);
    expect(hsvOf([0, 0, 255])).toEqual([120, 255, 255]);
    expect(hsvOf([255, 128, 0])).toEqual([15, 255, 255]);
    expect(hsvOf([128, 128, 128])).toEqual([0, 0, 128]);
    expect(hsvOf([0, 0, 0])).toEqual([0, 0, 0]);
  });
});

describe('SceneDetector', () => {
  it('reports a cut at the first frame of each new shot', () => {
    expect(
      cutsOf([...repeat(RED, 10), ...repeat(BLUE, 10), ...repeat(RED, 10)], { minLength: 5 })
    ).toEqual([10, 20]);
  });

  it('finds nothing in a single shot', () => {
    expect(cutsOf(repeat(RED, 30), { minLength: 5 })).toEqual([]);
  });

  it('ignores a change below the threshold', () => {
    const darker = solid([240, 0, 0]);
    expect(cutsOf([...repeat(RED, 10), ...repeat(darker, 10)], { minLength: 5 })).toEqual([]);
  });

  it('drops a flash shorter than the minimum scene length after a cut', () => {
    const frames = [...repeat(RED, 10), ...repeat(BLUE, 2), ...repeat(RED, 20)];

    expect(cutsOf(frames, { minLength: 5 })).toEqual([10]);
    expect(cutsOf(frames, { minLength: 0 })).toEqual([10, 12]);
  });
});
