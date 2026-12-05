/**
 * Master's limiter in plain sample math (ADR 028): what the module's must give, written from its
 * definition, one sample at a time and without the module's shortcuts.
 *
 * - Its gain in, then each sample's level: the larger of the sample and of the true-peak FIR's
 *   phases (ITU-R BS.1770-5, Annex 2) between it and each neighbour.
 * - The gain it wants: ceiling / level when over the ceiling (a hair under the one asked for),
 *   else 1; released toward 1 (time constant `release`), never above what it wants.
 * - The smallest of those gains over the lookahead, then their mean over the same length.
 * - The output: the input `latency` frames before, times that mean; the latency is the lookahead
 *   (5 ms) plus 5 frames for the FIR, made a whole number of blocks.
 */

/** The FIR's four phases: phase p of frame n reads frames n − 11 to n (tap k: frame n − k) */
export const TRUE_PEAK_PHASES = [
  [
    0.001708984375, 0.010986328125, -0.0196533203125, 0.033203125, -0.0594482421875,
    0.1373291015625, 0.97216796875, -0.102294921875, 0.047607421875, -0.026611328125,
    0.014892578125, -0.00830078125
  ],
  [
    -0.0291748046875, 0.029296875, -0.0517578125, 0.089111328125, -0.16650390625, 0.465087890625,
    0.77978515625, -0.2003173828125, 0.1015625, -0.0582275390625, 0.0330810546875, -0.0189208984375
  ],
  [
    -0.0189208984375, 0.0330810546875, -0.0582275390625, 0.1015625, -0.2003173828125, 0.77978515625,
    0.465087890625, -0.16650390625, 0.089111328125, -0.0517578125, 0.029296875, -0.0291748046875
  ],
  [
    -0.00830078125, 0.014892578125, -0.026611328125, 0.047607421875, -0.102294921875, 0.97216796875,
    0.1373291015625, -0.0594482421875, 0.033203125, -0.0196533203125, 0.010986328125, 0.001708984375
  ]
];

/** A limiter's latency and lookahead at a rate, frames */
export const limiterLatency = (rate, block = 128) => {
  const latency = Math.ceil((Math.round(0.005 * rate) + 5) / block) * block;
  return { latency, lookahead: latency - 5 };
};

/**
 * @param {Float64Array | Float32Array} left
 * @param {Float64Array | Float32Array} right
 * @param {{ gain?: number, ceiling?: number, release?: number, rate?: number }} [options] - dB,
 *   dBTP, ms
 * @returns {{ left: Float64Array, right: Float64Array, gains: Float64Array, latency: number }} -
 *   gains: the gain applied to each output frame
 */
export function referenceLimiter(
  left,
  right,
  { gain = 0, ceiling = -1, release = 100, rate = 48000 } = {}
) {
  const frames = left.length;
  const { latency, lookahead } = limiterLatency(rate);
  const limit = 10 ** (ceiling / 20) * (1 - 2 ** -20);
  const coefficient = Math.exp(-1 / ((release / 1000) * rate));
  const into = 10 ** (gain / 20);
  const y = [Float64Array.from(left, x => x * into), Float64Array.from(right, x => x * into)];
  const at = (channel, i) => (i < 0 || i >= frames ? 0 : y[channel][i]);

  /** The FIR's largest phase at frame n, in magnitude, of either channel */
  const fir = n => {
    let most = 0;
    for (const phase of TRUE_PEAK_PHASES) {
      for (const channel of [0, 1]) {
        let sum = 0;
        for (let k = 0; k < 12; k++) sum += phase[k] * at(channel, n - k);
        most = Math.max(most, Math.abs(sum));
      }
    }
    return most;
  };

  // The released gain of each sample, from its level
  const released = new Float64Array(frames);
  let last = 1;
  for (let s = 0; s < frames; s++) {
    const level = Math.max(Math.abs(at(0, s)), Math.abs(at(1, s)), fir(s + 5), fir(s + 6));
    const wanted = level > limit ? limit / level : 1;
    let next = 1 - (1 - last) * coefficient;
    if (1 - next < 1e-12) next = 1;
    last = Math.min(wanted, next);
    released[s] = last;
  }
  // The smallest released gain over each lookahead (those before the first are 1), by blocks of
  // the lookahead's length: the minimum from each block's start and to each block's end (van
  // Herk, Gil-Werman)
  const padded = Float64Array.from({ length: frames + lookahead - 1 }, (_, p) =>
    p < lookahead - 1 ? 1 : released[p - lookahead + 1]
  );
  const fromStart = new Float64Array(padded.length);
  const toEnd = new Float64Array(padded.length);
  for (let p = 0; p < padded.length; p++) {
    fromStart[p] = p % lookahead === 0 ? padded[p] : Math.min(fromStart[p - 1], padded[p]);
  }
  for (let p = padded.length - 1; p >= 0; p--) {
    const last = p % lookahead === lookahead - 1 || p === padded.length - 1;
    toEnd[p] = last ? padded[p] : Math.min(toEnd[p + 1], padded[p]);
  }
  // Their mean over the lookahead, from running sums (those before the first are 1 too)
  const sums = new Float64Array(frames + lookahead);
  for (let s = -lookahead + 1; s < frames; s++) {
    const p = s + lookahead - 1;
    const least = s < 0 ? 1 : Math.min(toEnd[p - lookahead + 1], fromStart[p]);
    sums[s + lookahead] = sums[s + lookahead - 1] + least;
  }

  const out = [new Float64Array(frames), new Float64Array(frames)];
  const gains = new Float64Array(frames);
  for (let n = 0; n < frames; n++) {
    // Output frame n: the input of `latency` frames before, times the mean ending at sample n − 6
    const s = n - 6;
    const applied = s < 0 ? 1 : (sums[s + lookahead] - sums[s]) / lookahead;
    gains[n] = applied;
    out[0][n] = at(0, n - latency) * applied;
    out[1][n] = at(1, n - latency) * applied;
  }
  return { left: out[0], right: out[1], gains, latency };
}
