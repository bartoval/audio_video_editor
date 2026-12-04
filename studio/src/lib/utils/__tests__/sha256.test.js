import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { createSha256 } from '../sha256';

/** Same bytes on every run */
const bytes = (length, seed = 1) =>
  Uint8Array.from({ length }, () => (seed = (seed * 1664525 + 1013904223) >>> 0) >>> 24);

describe('SHA-256 a piece at a time', () => {
  it('hashes the empty input and "abc" as FIPS 180-4 says', () => {
    const empty = createSha256();
    expect(empty.digest()).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    const abc = createSha256();
    abc.update(new TextEncoder().encode('abc'));
    expect(abc.digest()).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });

  it("hashes any length, cut anywhere, as Node's crypto does", () => {
    for (const length of [1, 55, 56, 63, 64, 65, 119, 120, 1000, 100003]) {
      const data = bytes(length, length);
      const expected = createHash('sha256').update(data).digest('hex');
      for (const piece of [1, 7, 64, 333, length]) {
        const hash = createSha256();
        for (let at = 0; at < length; at += piece) hash.update(data.subarray(at, at + piece));
        expect(hash.digest()).toBe(expected);
      }
    }
  });
});
