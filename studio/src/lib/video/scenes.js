// @ts-check

/**
 * The cuts of a video, with the algorithm of PySceneDetect's ContentDetector (0.7), as the Go
 * server ran it: the score of a frame is the mean absolute difference of its hue, saturation and
 * value from the previous frame, on frames about 256 pixels wide; a cut is a score at or above the
 * threshold, and cuts closer than the minimum scene length are merged.
 */

/** Width frames are reduced to before they are compared */
const ANALYSIS_WIDTH = 256;

/** Threshold on the 0-255 scale of the pixel values, PySceneDetect's default */
export const DEFAULT_THRESHOLD = 27;

/** Seconds: a cut closer than this to the previous one is merged with it */
export const DEFAULT_MIN_SCENE_LENGTH = 0.6;

/** @param {number} value */
const roundHalfEven = value => {
  const floor = Math.floor(value);
  const fraction = value - floor;

  if (fraction !== 0.5) return Math.round(value);

  return floor % 2 === 0 ? floor : floor + 1;
};

/**
 * Size frames are compared at: about 256 pixels wide, as PySceneDetect shrinks them
 * @param {number} width
 * @param {number} height
 */
export const analysisSize = (width, height) => {
  if (width <= ANALYSIS_WIDTH) return { width, height };

  const factor = width / ANALYSIS_WIDTH;

  return {
    width: Math.max(1, roundHalfEven(width / factor)),
    height: Math.max(1, roundHalfEven(height / factor))
  };
};

/** Fixed-point bits of the resize weights, as OpenCV */
const COEF_BITS = 11;

/**
 * For each output position, the two source positions it blends and their weights (summing to 2048)
 * @param {number} source
 * @param {number} target
 */
const linearTaps = (source, target) => {
  const scale = source / target;
  const positions = new Int32Array(2 * target);
  const weights = new Int32Array(2 * target);

  for (let index = 0; index < target; index++) {
    // float32 as OpenCV computes it
    let fraction = Math.fround((index + 0.5) * scale - 0.5);
    let start = Math.floor(fraction);
    fraction = Math.fround(fraction - start);

    if (start < 0) {
      start = 0;
      fraction = 0;
    }

    if (start >= source - 1) {
      start = source - 1;
      fraction = 0;
    }

    positions[2 * index] = start;
    positions[2 * index + 1] = Math.min(start + 1, source - 1);
    weights[2 * index] = roundHalfEven(Math.fround(1 - fraction) * (1 << COEF_BITS));
    weights[2 * index + 1] = roundHalfEven(fraction * (1 << COEF_BITS));
  }

  return { positions, weights };
};

/**
 * @typedef {Object} Resizer
 * @property {number} width - of the shrunk frame
 * @property {number} height
 * @property {Int32Array} columns - source columns to sample, two per output column
 * @property {Int32Array} rows - source rows to sample, two per output row
 * @property {(samples: Uint8Array | Uint8ClampedArray) => Uint8Array} resize - RGB of the sampled pixels
 *   (columns.length x rows.length) to the shrunk frame's RGB
 */

/**
 * Shrinks frames to the analysis size as cv2.resize(INTER_LINEAR) does, like PySceneDetect:
 * each output pixel blends only the 2x2 nearest source pixels, in 11-bit fixed point, so fine
 * detail is kept rather than averaged away; that detail weighs on the scores. Only those source
 * pixels are needed, which spares converting the whole frame.
 * @param {number} sourceWidth
 * @param {number} sourceHeight
 * @returns {Resizer}
 */
export function createResizer(sourceWidth, sourceHeight) {
  const { width, height } = analysisSize(sourceWidth, sourceHeight);
  const columns = linearTaps(sourceWidth, width);
  const rows = linearTaps(sourceHeight, height);
  const output = new Uint8Array(width * height * 3);
  const stride = columns.positions.length * 3;
  const round = 1 << (2 * COEF_BITS - 1);

  return {
    width,
    height,
    columns: columns.positions,
    rows: rows.positions,
    resize(samples) {
      const shift = 2 * COEF_BITS;
      let out = 0;

      for (let y = 0; y < height; y++) {
        const row0 = 2 * y * stride;
        const row1 = row0 + stride;
        const b0 = rows.weights[2 * y];
        const b1 = rows.weights[2 * y + 1];

        for (let x = 0, left = 0; x < width; x++, left += 6) {
          const a0 = columns.weights[2 * x];
          const a1 = columns.weights[2 * x + 1];
          const top = row0 + left;
          const bottom = row1 + left;

          // Red, green and blue: the two sampled pixels of a row are 3 bytes apart
          for (let channel = 0; channel < 3; channel++) {
            const upper = samples[top + channel] * a0 + samples[top + channel + 3] * a1;
            const lower = samples[bottom + channel] * a0 + samples[bottom + channel + 3] * a1;
            output[out++] = (upper * b0 + lower * b1 + round) >> shift;
          }
        }
      }

      return output;
    }
  };
}

// OpenCV's 8-bit RGB to HSV tables: hue in 0-179, saturation and value in 0-255
const HSV_SHIFT = 12;
const saturationDivisors = new Int32Array(256);
const hueDivisors = new Int32Array(256);

for (let index = 1; index < 256; index++) {
  saturationDivisors[index] = roundHalfEven((255 << HSV_SHIFT) / index);
  hueDivisors[index] = roundHalfEven((180 << HSV_SHIFT) / (6 * index));
}

/**
 * Convert packed RGB to packed HSV exactly as cv2.cvtColor(BGR2HSV)
 * @param {Uint8Array} rgb
 * @param {Uint8Array} hsv - three bytes per pixel
 */
export function toHSV(rgb, hsv) {
  const half = 1 << (HSV_SHIFT - 1);

  for (let index = 0; index < rgb.length; index += 3) {
    const red = rgb[index];
    const green = rgb[index + 1];
    const blue = rgb[index + 2];
    const value = Math.max(red, green, blue);
    const spread = value - Math.min(red, green, blue);
    let hue;

    if (value === red) hue = green - blue;
    else if (value === green) hue = blue - red + 2 * spread;
    else hue = red - green + 4 * spread;

    hue = (hue * hueDivisors[spread] + half) >> HSV_SHIFT;

    hsv[index] = hue < 0 ? hue + 180 : hue;
    hsv[index + 1] = (spread * saturationDivisors[value] + half) >> HSV_SHIFT;
    hsv[index + 2] = value;
  }
}

/** Finds cuts in a sequence of frames of the same size */
export class SceneDetector {
  #threshold;
  /** Frames */
  #minLength;
  #frame = 0;
  /** @type {Uint8Array | null} HSV of the previous frame */
  #previous = null;
  /** @type {Uint8Array | null} */
  #current = null;
  #cut = 0;
  #lastAbove = 0;
  /** Merging is allowed once a cut was found */
  #mergeOn = false;
  #merging = false;
  #mergeStart = 0;

  /** @param {{ threshold?: number, minLength?: number }} [options] - minLength in frames */
  constructor({ threshold = DEFAULT_THRESHOLD, minLength = 0 } = {}) {
    this.#threshold = threshold;
    this.#minLength = minLength;
  }

  /** Frame of the cut reported by the last add() that returned true; merged cuts make it earlier */
  get cut() {
    return this.#cut;
  }

  /**
   * Take the next frame
   * @param {Uint8Array} rgb - packed, three bytes per pixel
   * @returns {boolean} whether a cut was found
   */
  add(rgb) {
    const frame = this.#frame++;
    const size = rgb.length;

    if (this.#current?.length !== size) this.#current = new Uint8Array(size);

    toHSV(rgb, this.#current);

    if (!this.#previous) {
      // The first frame only sets the reference
      this.#previous = this.#current;
      this.#current = null;

      return false;
    }

    let hue = 0;
    let saturation = 0;
    let value = 0;
    const current = this.#current;
    const previous = this.#previous;

    for (let index = 0; index < size; index += 3) {
      hue += Math.abs(current[index] - previous[index]);
      saturation += Math.abs(current[index + 1] - previous[index + 1]);
      value += Math.abs(current[index + 2] - previous[index + 2]);
    }

    this.#previous = current;
    this.#current = previous;

    const pixels = size / 3;
    const score = (hue / pixels + saturation / pixels + value / pixels) / 3;

    return this.#filter(frame, score >= this.#threshold);
  }

  /**
   * PySceneDetect's FlashFilter in MERGE mode: a cut closer than the minimum length to the
   * previous frame above the threshold starts merging, which ends with a cut at the last frame
   * above the threshold once the scene is long enough
   * @param {number} frame
   * @param {boolean} above
   */
  #filter(frame, above) {
    if (this.#minLength <= 0) {
      this.#cut = frame;

      return above;
    }

    const lengthMet = frame - this.#lastAbove >= this.#minLength;

    if (above) this.#lastAbove = frame;

    if (this.#merging) {
      if (lengthMet && !above && this.#lastAbove - this.#mergeStart >= this.#minLength) {
        this.#merging = false;
        this.#cut = this.#lastAbove;

        return true;
      }

      return false;
    }

    if (!above) return false;

    if (lengthMet) {
      this.#mergeOn = true;
      this.#cut = frame;

      return true;
    }

    if (this.#mergeOn) {
      this.#merging = true;
      this.#mergeStart = frame;
    }

    return false;
  }
}
