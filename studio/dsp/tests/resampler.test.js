/**
 * The import's resampler (ADR 016, section 2) in Node, on src/lib/audio/resampler/resampler.wasm
 * as committed: lengths, alignment, independence from how the input is cut, channels. Its
 * spectrum (C4: THD+N, images, passband) is measured by tests/integration/Resampling.
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadResampler } from '../../src/lib/audio/resampler/resampler.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const bytes = readFileSync(
  path.join(here, '..', '..', 'src', 'lib', 'audio', 'resampler', 'resampler.wasm')
);
const resampler = await loadResampler(bytes);
const TO = 48000;
const RATES = [22050, 32000, 44100, 48000, 88200, 96000];

/** Same numbers on every run */
const noise = (frames, seed = 1) => {
  const out = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    out[i] = seed / 2 ** 32 - 0.5;
  }
  return out;
};

/** The whole output of `channels` (planar), pushed in pieces of `piece` frames */
const resample = (from, channels, piece = Infinity) => {
  const stream = resampler.open({ from, to: TO, channels: channels.length });
  const pieces = [];
  const length = channels[0].length;
  for (let start = 0; start < length; start += Math.min(piece, length)) {
    pieces.push(stream.push(channels.map(data => data.subarray(start, start + piece))));
  }
  pieces.push(stream.finish());
  stream.close();
  const out = new Float32Array(pieces.reduce((sum, p) => sum + p.length, 0));
  pieces.reduce((at, p) => (out.set(p, at), at + p.length), 0);
  return out;
};

describe('the resampler', () => {
  it.each(RATES)('gives round(n × 48000 / %i) frames, for any n', from => {
    for (const frames of [1, 7, 1000, 44101, 123457]) {
      const out = resample(from, [noise(frames)]);
      expect(out.length).toBe(Math.round((frames * TO) / from));
    }
  });

  it.each(RATES)('gives the same samples from %i Hz however the input is cut', from => {
    const input = [noise(30011, 3), noise(30011, 4)];
    const whole = resample(from, input);
    for (const piece of [1, 333, 4096, 10000]) {
      expect(
        Buffer.from(resample(from, input, piece).buffer).equals(Buffer.from(whole.buffer))
      ).toBe(true);
    }
  });

  it.each(RATES.filter(rate => rate !== TO))(
    'puts an impulse at %i Hz on the frame it lands on at 48 kHz, no latency left',
    from => {
      const input = new Float32Array(from);
      const at = from / 10;
      input[at] = 1;
      const out = resample(from, [input]);
      const peak = out.reduce(
        (best, value, i) => (Math.abs(value) > Math.abs(out[best]) ? i : best),
        0
      );

      expect(peak).toBe(TO / 10);
      // Linear phase: the same on both sides of the peak
      for (let i = 1; i < 200; i++)
        expect(Math.abs(out[peak - i] - out[peak + i])).toBeLessThan(1e-6);
    }
  );

  it('leaves 48 kHz untouched', () => {
    const input = [noise(50001, 5), noise(50001, 6)];
    const out = resample(TO, input, 777);
    const interleaved = new Float32Array(input[0].length * 2);
    input[0].forEach((value, i) => {
      interleaved[i * 2] = value;
      interleaved[i * 2 + 1] = input[1][i];
    });

    expect(Buffer.from(out.buffer).equals(Buffer.from(interleaved.buffer))).toBe(true);
  });

  it('resamples each channel on its own, from one to eight', () => {
    const input = Array.from({ length: 8 }, (_, c) => noise(20000, c + 10));
    const all = resample(44100, input);
    input.forEach((data, c) => {
      const alone = resample(44100, [data]);
      for (let i = 0; i < alone.length; i++) expect(all[i * 8 + c]).toBe(alone[i]);
    });
    expect(() => resampler.open({ from: 44100, to: TO, channels: 9 })).toThrow();
  });
});
