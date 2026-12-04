import { describe, it, expect } from 'vitest';
import { loadWeights } from '../weights';

/** A device that keeps what is written to its buffers. */
const fakeDevice = () => {
  const written = [];
  return {
    written,
    createBuffer: ({ size }) => ({ size }),
    queue: { writeBuffer: (buffer, offset, data) => written.push(Float32Array.from(data)) }
  };
};

describe('loadWeights', () => {
  it('widens a float16 file to float32 and doubles its offsets', () => {
    // float16 bits: 1.0 = 0x3c00, -2.0 = 0xc000, 0.5 = 0x3800, 65504 = 0x7bff
    const data = new Uint16Array(256 + 2);
    data.set([0x3c00, 0xc000], 0);
    data.set([0x3800, 0x7bff], 128); // second tensor at byte 256
    const device = fakeDevice();
    const weight = loadWeights(
      device,
      {
        dtype: 'float16',
        align: 256,
        bytes: data.byteLength,
        tensors: { first: { offset: 0, shape: [2] }, second: { offset: 256, shape: [2] } }
      },
      data.buffer
    );

    const [floats] = device.written;
    expect(Array.from(floats.subarray(0, 2))).toEqual([1, -2]);
    expect(weight('second').offset).toBe(512);
    expect(Array.from(floats.subarray(128, 130))).toEqual([0.5, 65504]);
  });

  it('keeps a float32 file as it is', () => {
    const data = new Float32Array([1.5, -3]);
    const device = fakeDevice();
    const weight = loadWeights(
      device,
      { align: 256, bytes: 8, tensors: { only: { offset: 0, shape: [2] } } },
      data.buffer
    );
    expect(Array.from(device.written[0])).toEqual([1.5, -3]);
    expect(weight('only').offset).toBe(0);
  });

  it('names a missing weight', () => {
    const weight = loadWeights(
      fakeDevice(),
      { align: 256, bytes: 4, tensors: {} },
      new ArrayBuffer(4)
    );
    expect(() => weight('nope')).toThrow('Missing weight: nope');
  });
});
