// @ts-check

import { createResizer } from './scenes';

/** Kr and Kb of the YUV matrices */
const MATRICES = { bt709: [0.2126, 0.0722], bt601: [0.299, 0.114] };

/** Chroma subsampling of the planar formats; NV12 interleaves U and V in one plane */
const YUV_FORMATS = {
  I420: { across: 2, down: 2, interleaved: false },
  I420A: { across: 2, down: 2, interleaved: false },
  I422: { across: 2, down: 1, interleaved: false },
  I444: { across: 1, down: 1, interleaved: false },
  NV12: { across: 2, down: 2, interleaved: true }
};

/** Byte of red, green and blue in each four-byte pixel */
const RGB_FORMATS = { RGBA: [0, 1, 2], RGBX: [0, 1, 2], BGRA: [2, 1, 0], BGRX: [2, 1, 0] };

/** Fixed-point bits of the YUV to RGB tables */
const YUV_BITS = 16;

/** @type {Map<string, { luma: Int32Array, redFromV: Int32Array, greenFromU: Int32Array, greenFromV: Int32Array, blueFromU: Int32Array }>} */
const yuvTables = new Map();

/**
 * Lookup tables from Y, U and V bytes to their share of R, G and B, in 16-bit fixed point, for
 * the frame's color space: BT.709 when the frame says so, BT.601 otherwise (ffmpeg's default),
 * limited range unless marked full. The luma table carries the rounding.
 * @param {VideoColorSpace | null} colorSpace
 */
const tablesFor = colorSpace => {
  const matrix = colorSpace?.matrix === 'bt709' ? 'bt709' : 'bt601';
  const full = colorSpace?.fullRange === true;
  const key = `${matrix}:${full}`;
  const cached = yuvTables.get(key);

  if (cached) return cached;

  const [kr, kb] = MATRICES[matrix];
  const kg = 1 - kr - kb;
  const chroma = full ? 1 : 255 / 224;
  const lumaScale = full ? 1 : 255 / 219;
  const lumaOffset = full ? 0 : 16;
  const one = 1 << YUV_BITS;
  const table = (/** @type {(value: number) => number} */ of) =>
    Int32Array.from({ length: 256 }, (_, value) => Math.round(of(value) * one));
  const tables = {
    luma: table(value => (value - lumaOffset) * lumaScale + 0.5),
    redFromV: table(value => 2 * (1 - kr) * chroma * (value - 128)),
    greenFromU: table(value => ((2 * kb * (1 - kb)) / kg) * chroma * (value - 128)),
    greenFromV: table(value => ((2 * kr * (1 - kr)) / kg) * chroma * (value - 128)),
    blueFromU: table(value => 2 * (1 - kb) * chroma * (value - 128))
  };

  yuvTables.set(key, tables);

  return tables;
};

/**
 * Reads decoded frames as RGB at the analysis size of scene detection. The pixels the resize
 * blends are read straight from the frame's planes, so only they are converted to RGB; formats
 * without a plane layout known here (10-bit, for one) are drawn on a canvas instead.
 */
export function createFrameReader() {
  /** @type {import('./scenes').Resizer | null} */
  let resizer = null;
  let sourceWidth = 0;
  let sourceHeight = 0;
  let samples = new Uint8ClampedArray(0);
  let bytes = new Uint8Array(0);
  /** @type {OffscreenCanvasRenderingContext2D | null} */
  let canvas = null;

  /** @param {VideoFrame} frame */
  const sizeFor = frame => {
    const { width, height } = frame.visibleRect ?? {
      width: frame.codedWidth,
      height: frame.codedHeight
    };

    if (resizer && width === sourceWidth && height === sourceHeight) return resizer;

    sourceWidth = width;
    sourceHeight = height;
    resizer = createResizer(width, height);
    samples = new Uint8ClampedArray(resizer.columns.length * resizer.rows.length * 3);
    chromaColumns = new Map();
    canvas = null;

    return resizer;
  };

  /** Byte of each sampled column in a chroma row, per subsampling and layout: computed once */
  /** @type {Map<string, Int32Array>} */
  let chromaColumns = new Map();

  /**
   * @param {PlaneLayout[]} layout
   * @param {keyof typeof YUV_FORMATS} format
   * @param {VideoColorSpace | null} colorSpace
   * @param {import('./scenes').Resizer} target
   */
  const sampleYuv = (layout, format, colorSpace, { columns, rows }) => {
    const { across, down, interleaved } = YUV_FORMATS[format];
    const { luma, redFromV, greenFromU, greenFromV, blueFromU } = tablesFor(colorSpace);
    const key = `${across}:${interleaved}`;
    let chromaColumn = chromaColumns.get(key);

    if (!chromaColumn) {
      // Nearest chroma sample, as ffmpeg's unscaled conversion; NV12 keeps U and V side by side
      chromaColumn = columns.map(x => Math.floor(x / across) * (interleaved ? 2 : 1));
      chromaColumns.set(key, chromaColumn);
    }

    const [lumaPlane, first, second] = layout;
    const shift = YUV_BITS;
    let out = 0;

    for (let row = 0; row < rows.length; row++) {
      const y = rows[row];
      const chromaY = Math.floor(y / down);
      const lumaRow = lumaPlane.offset + y * lumaPlane.stride;
      const uRow = first.offset + chromaY * first.stride;
      const vRow = interleaved ? uRow + 1 : second.offset + chromaY * second.stride;

      for (let column = 0; column < columns.length; column++) {
        const lumaValue = luma[bytes[lumaRow + columns[column]]];
        const u = bytes[uRow + chromaColumn[column]];
        const v = bytes[vRow + chromaColumn[column]];

        // Uint8ClampedArray clamps to 0-255; the luma table rounded already
        samples[out++] = (lumaValue + redFromV[v]) >> shift;
        samples[out++] = (lumaValue - greenFromU[u] - greenFromV[v]) >> shift;
        samples[out++] = (lumaValue + blueFromU[u]) >> shift;
      }
    }
  };

  /**
   * @param {PlaneLayout} plane
   * @param {number[]} order
   * @param {import('./scenes').Resizer} target
   */
  const sampleRgb = (plane, order, { columns, rows }) => {
    let out = 0;

    for (let row = 0; row < rows.length; row++) {
      const start = plane.offset + rows[row] * plane.stride;

      for (let column = 0; column < columns.length; column++) {
        const pixel = start + columns[column] * 4;
        samples[out++] = bytes[pixel + order[0]];
        samples[out++] = bytes[pixel + order[1]];
        samples[out++] = bytes[pixel + order[2]];
      }
    }
  };

  /**
   * @param {VideoFrame} frame
   * @param {import('./scenes').Resizer} target
   */
  const drawn = (frame, { width, height }) => {
    canvas ??= new OffscreenCanvas(width, height).getContext('2d', { willReadFrequently: true });

    if (!canvas) throw new Error('No 2D canvas to read the frames.');

    // Bilinear from the nearest source pixels, as INTER_LINEAR: 'medium' and 'high' average more
    canvas.imageSmoothingQuality = 'low';
    canvas.drawImage(frame, 0, 0, width, height);

    const rgba = canvas.getImageData(0, 0, width, height).data;
    const rgb = new Uint8Array(width * height * 3);

    for (let source = 0, target = 0; source < rgba.length; source += 4, target += 3) {
      rgb[target] = rgba[source];
      rgb[target + 1] = rgba[source + 1];
      rgb[target + 2] = rgba[source + 2];
    }

    return rgb;
  };

  return {
    /**
     * The frame as packed RGB at the analysis size
     * @param {VideoFrame} frame
     * @returns {Promise<Uint8Array>}
     */
    async read(frame) {
      const target = sizeFor(frame);
      const { format } = frame;
      const known = format && (format in YUV_FORMATS || format in RGB_FORMATS);

      if (!known) return drawn(frame, target);

      const size = frame.allocationSize();
      if (bytes.length < size) bytes = new Uint8Array(size);
      const layout = await frame.copyTo(bytes);

      if (format in RGB_FORMATS) sampleRgb(layout[0], RGB_FORMATS[format], target);
      else
        sampleYuv(
          layout,
          /** @type {keyof typeof YUV_FORMATS} */ (format),
          frame.colorSpace,
          target
        );

      return target.resize(samples);
    }
  };
}
