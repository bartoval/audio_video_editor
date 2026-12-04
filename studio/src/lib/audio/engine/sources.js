// @ts-check

/**
 * @typedef {import('../../../project/mix').SourceMix} SourceMix
 * @typedef {import('../../../project/mix').ClipMix} ClipMix
 */

/**
 * The region of the library file a clip's audio comes from: a window of the whole file, or
 * the region its render is made of
 * @param {SourceMix} source
 * @param {ClipMix} clip
 */
export const regionOf = (source, clip) =>
  source.region ?? { start: clip.offset, end: clip.offset + clip.duration };
