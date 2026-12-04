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

/** Audio in one piece, and its format */
const audio = channels => ({
  pieces: [channels.map(channel => Float32Array.from(channel))],
  format: { sampleRate: 48000, numberOfChannels: channels.length, frames: channels[0].length }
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

    const { pieces, format } = audio([
      [0, 1, -1, 2],
      [0.5, -0.5, 0, -3]
    ]);
    await writeWav(pieces, stream, format);

    const file = bytes();
    const samples = new Int16Array(file.buffer.slice(44));
    expect(file.byteLength).toBe(44 + 4 * 2 * 2);
    expect(Array.from(samples)).toEqual([0, 16383, 32767, -16384, -32768, 0, 32767, -32768]);
  });

  it('writes each piece as it comes, and takes the next only then', async () => {
    const { stream, chunks } = memoryStream();
    const taken = [];
    async function* pieces() {
      for (const length of [48000, 48000, 10]) {
        // What was taken before this piece is written already
        taken.push(chunks.length);
        yield [new Float32Array(length), new Float32Array(length)];
      }
    }

    await writeWav(pieces(), stream, { sampleRate: 48000, numberOfChannels: 2, frames: 96010 });

    expect(chunks.map(chunk => chunk.byteLength)).toEqual([44, 48000 * 4, 48000 * 4, 10 * 4]);
    expect(taken).toEqual([1, 2, 3]);
  });

  it('rejects pieces that do not add up to the frames of its header', async () => {
    const { stream } = memoryStream();
    const { pieces, format } = audio([[0, 0]]);

    await expect(writeWav(pieces, stream, { ...format, frames: 3 })).rejects.toThrow(
      'The WAV has 2 frames, not 3'
    );
  });

  it('rejects when the file cannot be written, for example a full disk', async () => {
    const stream = new WritableStream({
      write: () => Promise.reject(new DOMException('No space left', 'QuotaExceededError'))
    });

    const { pieces, format } = audio([[0, 0]]);

    await expect(writeWav(pieces, stream, format)).rejects.toThrow('No space left');
  });
});
