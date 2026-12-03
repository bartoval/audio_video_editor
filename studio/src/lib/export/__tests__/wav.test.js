import { describe, it, expect } from 'vitest';
import { wavHeader, writeWav } from '../wav';

/** A WritableStream that keeps what it receives, and the bytes joined */
const memoryStream = () => {
  const chunks = [];
  const stream = new WritableStream({ write: chunk => chunks.push(chunk) });
  const bytes = () => {
    const all = new Uint8Array(chunks.reduce((size, chunk) => size + chunk.byteLength, 0));
    chunks.reduce((offset, chunk) => (all.set(chunk, offset), offset + chunk.byteLength), 0);
    return all;
  };

  return { stream, chunks, bytes };
};

/** What writeWav reads of an AudioBuffer */
const audio = (channels, sampleRate = 48000) => ({
  sampleRate,
  numberOfChannels: channels.length,
  length: channels[0].length,
  getChannelData: channel => Float32Array.from(channels[channel])
});

const text = (view, offset) =>
  String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset, 4));

describe('wavHeader', () => {
  it('describes 16-bit PCM at the rate and channels of the audio', () => {
    const view = new DataView(
      wavHeader({ sampleRate: 48000, numberOfChannels: 2, frames: 10 }).buffer
    );

    expect(text(view, 0)).toBe('RIFF');
    expect(view.getUint32(4, true)).toBe(36 + 40);
    expect(text(view, 8)).toBe('WAVE');
    expect(view.getUint16(20, true)).toBe(1);
    expect(view.getUint16(22, true)).toBe(2);
    expect(view.getUint32(24, true)).toBe(48000);
    expect(view.getUint32(28, true)).toBe(48000 * 4);
    expect(view.getUint16(32, true)).toBe(4);
    expect(view.getUint16(34, true)).toBe(16);
    expect(text(view, 36)).toBe('data');
    expect(view.getUint32(40, true)).toBe(40);
  });
});

describe('writeWav', () => {
  it('writes the channels interleaved, clipped to full scale', async () => {
    const { stream, bytes } = memoryStream();

    await writeWav(
      audio([
        [0, 1, -1, 2],
        [0.5, -0.5, 0, -3]
      ]),
      stream
    );

    const file = bytes();
    const samples = new Int16Array(file.buffer.slice(44));
    expect(file.byteLength).toBe(44 + 4 * 2 * 2);
    expect(Array.from(samples)).toEqual([0, 16383, 32767, -16384, -32768, 0, 32767, -32768]);
  });

  it('writes long audio a second at a time instead of in one copy', async () => {
    const { stream, chunks } = memoryStream();
    const length = 48000 * 2 + 10;

    await writeWav(audio([new Float32Array(length), new Float32Array(length)]), stream);

    expect(chunks.map(chunk => chunk.byteLength)).toEqual([44, 48000 * 4, 48000 * 4, 10 * 4]);
  });

  it('rejects when the file cannot be written, for example a full disk', async () => {
    const stream = new WritableStream({
      write: () => Promise.reject(new DOMException('No space left', 'QuotaExceededError'))
    });

    await expect(writeWav(audio([[0, 0]]), stream)).rejects.toThrow('No space left');
  });
});
