import { describe, it, expect, vi } from 'vitest';
import { answerChunks, messageOf } from '../chunkPort';

/** A port whose messages are kept, and that can be sent one */
const fakePort = () => {
  const port = { onmessage: null, postMessage: vi.fn() };
  return { port, send: data => port.onmessage({ data }) };
};

const settle = () => new Promise(resolve => setTimeout(resolve, 0));

describe('answerChunks', () => {
  it('answers each chunk with its stems, one at a time, in order', async () => {
    const { port, send } = fakePort();
    let running = 0;
    let most = 0;
    answerChunks(port, async (input, frames) => {
      running += 1;
      most = Math.max(most, running);
      await settle();
      running -= 1;
      return Float32Array.from(input, value => value * frames);
    });

    send({ id: 1, input: Float32Array.of(1, 2), frames: 2 });
    send({ id: 2, input: Float32Array.of(3), frames: 10 });
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledTimes(2));

    expect(most).toBe(1);
    const [[first, transfer], [second]] = port.postMessage.mock.calls;
    expect(first).toEqual({ id: 1, stems: Float32Array.of(2, 4) });
    expect(transfer).toEqual([first.stems.buffer]);
    expect(second).toEqual({ id: 2, stems: Float32Array.of(30) });
  });

  it('answers a chunk that failed with why, and goes on with the next', async () => {
    const { port, send } = fakePort();
    answerChunks(port, async input => {
      if (input.length === 0) throw new Error('empty chunk');
      return input;
    });

    send({ id: 1, input: new Float32Array(0), frames: 0 });
    send({ id: 2, input: Float32Array.of(5), frames: 1 });
    await vi.waitFor(() => expect(port.postMessage).toHaveBeenCalledTimes(2));

    expect(port.postMessage.mock.calls[0][0]).toEqual({ id: 1, error: 'empty chunk' });
    expect(port.postMessage.mock.calls[1][0]).toEqual({ id: 2, stems: Float32Array.of(5) });
  });

  it('tells an error by its message, anything else as text', () => {
    expect(messageOf(new Error('lost'))).toBe('lost');
    expect(messageOf('plain')).toBe('plain');
  });
});
