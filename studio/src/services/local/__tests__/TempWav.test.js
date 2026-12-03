import { describe, it, expect } from 'vitest';
import { interleave, wavHeader } from '../TempWav';

describe('TempWav', () => {
  it('writes a float32 WAV header', () => {
    const header = new DataView(wavHeader(1000, 2, 48000).buffer);
    const text = at => String.fromCharCode(...new Uint8Array(header.buffer, at, 4));
    expect([text(0), text(8), text(12), text(36)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(header.getUint32(4, true)).toBe(36 + 8000);
    expect(header.getUint16(20, true)).toBe(3); // IEEE float
    expect(header.getUint16(22, true)).toBe(2);
    expect(header.getUint32(24, true)).toBe(48000);
    expect(header.getUint32(28, true)).toBe(48000 * 2 * 4);
    expect(header.getUint16(32, true)).toBe(8);
    expect(header.getUint16(34, true)).toBe(32);
    expect(header.getUint32(40, true)).toBe(8000);
  });

  it('interleaves planar channels', () => {
    expect(Array.from(interleave([Float32Array.of(1, 2, 3), Float32Array.of(-1, -2, -3)]))).toEqual(
      [1, -1, 2, -2, 3, -3]
    );
    expect(Array.from(interleave([Float32Array.of(0.5, 0.25)]))).toEqual([0.5, 0.25]);
  });
});
