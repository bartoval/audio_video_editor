// @ts-check

import Buffer from '../nodes/Buffer';

/**
 * @typedef {import('../../../project/mix').SourceMix} SourceMix
 * @typedef {import('../../../project/mix').ClipMix} ClipMix
 * @typedef {import('../nodes/Buffer').AudioLoader} AudioLoader
 */

/**
 * The region of the library file a clip's audio comes from: a window of the whole file, or
 * the region its render is made of
 * @param {SourceMix} source
 * @param {ClipMix} clip
 */
export const regionOf = (source, clip) =>
  source.region ?? { start: clip.offset, end: clip.offset + clip.duration };

/**
 * The audio a clip plays, loaded (or rendered) from the library
 * @param {SourceMix} source
 * @param {ClipMix} clip
 * @param {AudioLoader} loader
 */
export function loadClipAudio(source, clip, loader) {
  const region = regionOf(source, clip);

  return new Buffer({
    idTrack: source.audioId,
    sourceStart: region.start,
    sourceEnd: region.end,
    stretchFactor: source.stretch,
    pitchValue: source.pitch,
    loader
  });
}
