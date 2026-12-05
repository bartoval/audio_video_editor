// @ts-check

import { loadResampler } from '../audio/resampler/resampler';
import resamplerUrl from '../audio/resampler/resampler.wasm?url';

/**
 * Planar pieces at one rate as interleaved pieces at another, through the import's resampler
 * (r8brain-free-src, ADR 016; C4 from 48 to 44.1 kHz too): round(frames × to / from) frames in
 * all, the first aligned with the first input frame, the same samples whatever the pieces.
 * @param {AsyncIterable<Float32Array[]>} pieces
 * @param {{ from: number, to: number, channels: number }} rates
 * @returns {AsyncGenerator<Float32Array>}
 */
export async function* resampled(pieces, { from, to, channels }) {
  const resampler = await loadResampler(await (await fetch(resamplerUrl)).arrayBuffer());
  const stream = resampler.open({ from, to, channels });
  try {
    for await (const piece of pieces) {
      const samples = stream.push(piece);
      if (samples.length) yield samples;
    }
    const tail = stream.finish();
    if (tail.length) yield tail;
  } finally {
    stream.close();
  }
}
