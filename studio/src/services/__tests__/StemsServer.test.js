import { describe, it, expect, vi, afterEach } from 'vitest';
import { isAvailable, readReply, separate } from '../StemsServer';

const STEMS = ['drums', 'bass', 'other', 'vocals'];
const encoder = new TextEncoder();

/** The server's reply for `channels` (one array each): stem s is the input times (s + 1). */
function reply(channels, blockFrames, progress = [0.5]) {
  const frames = channels[0].length;
  const parts = progress.map(value => encoder.encode(`${JSON.stringify({ progress: value })}\n`));
  parts.push(
    encoder.encode(
      `${JSON.stringify({ stems: STEMS, channels: channels.length, frames, sampleRate: 48000, blockFrames })}\n`
    )
  );
  for (let start = 0; start < frames; start += blockFrames) {
    const end = Math.min(start + blockFrames, frames);
    for (let stem = 0; stem < STEMS.length; stem++) {
      for (const channel of channels) {
        parts.push(
          new Uint8Array(channel.slice(start, end).map(value => value * (stem + 1)).buffer)
        );
      }
    }
  }
  const bytes = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    bytes.set(part, at);
    at += part.length;
  }
  return bytes;
}

/** A stream that delivers `bytes` cut at the given sizes, in a loop. */
const streamOf = (bytes, sizes) =>
  new ReadableStream({
    start(controller) {
      for (let at = 0, index = 0; at < bytes.length; index++) {
        const size = sizes[index % sizes.length];
        controller.enqueue(bytes.slice(at, at + size));
        at += size;
      }
      controller.close();
    }
  });

/** readReply() into whole stems. */
async function collect(stream) {
  const progress = [];
  const outputs = [];
  await readReply(stream, {
    onProgress: value => progress.push(value),
    onOutput: output => outputs.push(output)
  });
  return { progress, outputs };
}

describe('StemsServer', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads progress, then the stems block by block, however the stream is cut', async () => {
    const left = Float32Array.from({ length: 10 }, (_, index) => index / 10);
    const right = Float32Array.from({ length: 10 }, (_, index) => -index / 10);
    for (const sizes of [[1], [3, 7], [1000]]) {
      const { progress, outputs } = await collect(
        streamOf(reply([left, right], 4, [0.2, 0.7]), sizes)
      );
      expect(progress).toEqual([0.2, 0.7]);
      expect(outputs.map(output => output.start)).toEqual([0, 4, 8]);
      const vocals = outputs.flatMap(output => Array.from(output.stems[3][1]));
      expect(vocals).toEqual(Array.from(right, value => Math.fround(value * 4)));
      expect(outputs[2].stems[0][0]).toHaveLength(2);
    }
  });

  it('turns an error line into an exception', async () => {
    const stream = streamOf(encoder.encode('{"progress":0.1}\n{"error":"out of memory"}\n'), [5]);
    await expect(collect(stream)).rejects.toThrow('out of memory');
  });

  it('notices a reply cut short', async () => {
    const bytes = reply([Float32Array.of(1, 2, 3)], 4);
    await expect(collect(streamOf(bytes.slice(0, bytes.length - 4), [8]))).rejects.toThrow('early');
  });

  it('sends the track as planar float32, with its rate and channels', async () => {
    const left = Float32Array.of(0.1, 0.2);
    const right = Float32Array.of(-0.1, -0.2);
    const fetchMock = vi.fn(async () => new Response(streamOf(reply([left, right], 8), [64])));
    vi.stubGlobal('fetch', fetchMock);

    const outputs = [];
    await separate([left, right], 48000, { onOutput: output => outputs.push(output) });

    const [url, request] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/v1/stems?sampleRate=48000&channels=2');
    expect(request.method).toBe('POST');
    expect(Array.from(request.body)).toEqual(Array.from(Float32Array.of(0.1, 0.2, -0.1, -0.2)));
    expect(outputs).toHaveLength(1);
  });

  it('reports the server error of a rejected request', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({ error: { message: 'stem separation is not configured' } }, { status: 503 })
      )
    );
    await expect(separate([Float32Array.of(0)], 44100, { onOutput: () => {} })).rejects.toThrow(
      'not configured'
    );
  });

  it('is available only when the server says it separates stems', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ status: 'ok', stems: true }))
    );
    expect(await isAvailable()).toBe(true);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json({ status: 'ok', stems: false }))
    );
    expect(await isAvailable()).toBe(false);
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Promise.reject(new TypeError('Failed to fetch')))
    );
    expect(await isAvailable()).toBe(false);
  });
});
