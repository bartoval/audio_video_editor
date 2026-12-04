/**
 * The import fixtures' source (make.mjs): 1.5 s of stereo at 44.1 kHz whose features line up only
 * one way: a rising chirp and clicks on the left, bursts of noise and a low tone on the right.
 */
export const RATE = 44100;
export const FRAMES = Math.round(1.5 * RATE);

/** The source, interleaved float32 */
export function source() {
  const samples = new Float32Array(FRAMES * 2);
  let seed = 7;
  let phase = 0;
  for (let i = 0; i < FRAMES; i++) {
    const t = i / RATE;
    // 60 Hz to 16 kHz, exponentially
    phase += (2 * Math.PI * 60 * Math.pow(16000 / 60, t / 1.5)) / RATE;
    const click = i % Math.round(0.25 * RATE) === 0 ? 0.6 : 0;
    seed = (seed * 1664525 + 1013904223) >>> 0;
    const burst = t % 0.31 < 0.02 ? 0.4 * (seed / 2 ** 32 - 0.5) * 2 : 0;
    samples[i * 2] = 0.3 * Math.sin(phase) + click;
    samples[i * 2 + 1] = burst + 0.1 * Math.sin((2 * Math.PI * 330 * i) / RATE);
  }
  return samples;
}
