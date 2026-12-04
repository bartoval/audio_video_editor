let scaleFactorX = -1;
let scale = -1;
let preciseFrame;

/** Epsilon for scale comparison (floating point tolerance) */
export const SCALE_EPSILON = 0.0000001;

/** Set timeline scale */
export const setScale = newScale => {
  scale = newScale;
};

/** Get timeline scale */
export const getScale = () => scale;

/** Set scale factor for time/position conversion */
export const setScaleFactor = newScaleFactor => {
  scaleFactorX = newScaleFactor;
};

/** Convert time (seconds) to pixel position */
export const getPosXFromTime = sec => {
  if (isNaN(sec) || sec < 0) {
    throw new Error('wrong input: time is ' + sec);
  }

  return scaleFactorX * sec;
};

/** Convert pixel position to time (seconds) */
export const getTimeFromPosX = posX => {
  if (isNaN(posX) || posX < 0) {
    throw new Error('wrong input: posX is ' + posX);
  }

  return posX / scaleFactorX;
};

/** Calculate frame rate from delta time */
export const setFrames = deltaTime => {
  const fps = 1 / deltaTime;
  preciseFrame = 1 / (scale * fps);
};

/** Get frame info */
export const getFrames = () => ({
  frame: Math.ceil(preciseFrame),
  preciseFrame: parseFloat(preciseFrame)
});

/** Check if two scales are different (accounting for floating point precision) */
export const scaleChanged = (scale1, scale2) => Math.abs(scale1 - scale2) >= SCALE_EPSILON;

/** Check if two scales are equal (accounting for floating point precision) */
export const scalesEqual = (scale1, scale2) => Math.abs(scale1 - scale2) < SCALE_EPSILON;

export default {
  SCALE_EPSILON,
  setScale,
  getScale,
  setScaleFactor,
  getPosXFromTime,
  getTimeFromPosX,
  setFrames,
  getFrames,
  scaleChanged,
  scalesEqual
};
