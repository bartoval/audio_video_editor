// @ts-check

/**
 * The parallel time-stretch's pieces (ParallelStretchWorker): where each piece of the input
 * starts and ends, and how the stretched pieces are joined back. Two neighbours share exactly
 * `overlap` input frames, which become the crossfade between them; each stretched piece lands
 * where its input start falls at the stretch, and the whole is exactly `length × factor` frames:
 * nothing played twice, nothing lost at the end.
 */

/**
 * @typedef {{ start: number, end: number }} ChunkRange - input frames, end exclusive
 */

/**
 * `count` pieces of `length` frames, each but the first starting `overlap` frames before the
 * previous one ends
 * @param {number} length
 * @param {number} count
 * @param {number} overlap
 * @returns {ChunkRange[]}
 */
export function planChunks(length, count, overlap) {
  const size = Math.floor(length / count);
  return Array.from({ length: count }, (_, index) => ({
    start: index === 0 ? 0 : Math.max(0, index * size - overlap),
    end: index === count - 1 ? length : (index + 1) * size
  }));
}

/**
 * The stretched pieces of one channel joined: each at its input start times `factor`, crossfaded
 * linearly with the one before where they overlap; a piece longer than its share is cut, a
 * shorter one ends in silence
 * @param {Float32Array[]} pieces - stretched, in order
 * @param {ChunkRange[]} plan - their input ranges
 * @param {number} factor - output length / input length
 * @param {number} length - input frames
 * @returns {Float32Array}
 */
export function joinChunks(pieces, plan, factor, length) {
  const output = new Float32Array(Math.round(length * factor));
  let previousEnd = 0;
  pieces.forEach((piece, index) => {
    const from = Math.round(plan[index].start * factor);
    const to = index === pieces.length - 1 ? output.length : Math.round(plan[index].end * factor);
    const fade = Math.max(0, previousEnd - from);
    for (let at = from; at < to; at++) {
      const sample = piece[at - from] ?? 0;
      const k = at - from;
      if (k < fade) {
        const weight = k / fade;
        output[at] = output[at] * (1 - weight) + sample * weight;
      } else {
        output[at] = sample;
      }
    }
    previousEnd = to;
  });
  return output;
}
