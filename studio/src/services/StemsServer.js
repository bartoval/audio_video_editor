// @ts-check
/**
 * Stem separation on the local server (ADR 013), with CUDA where it has it: the track goes as
 * decoded float32, the stems come back in a stream, a block of frames at a time, in the same shape
 * as the browser engine's (lib/stems/separate.js Output). The server keeps nothing.
 */
import { STEMS_ROUTES } from '../config/routes';

/** @typedef {import('../lib/stems/separate').Output} Output */

/** Whether the local server answers and offers stem separation. */
export async function isAvailable() {
  try {
    const response = await fetch(STEMS_ROUTES.health, { signal: AbortSignal.timeout(2000) });
    return response.ok && (await response.json()).stems === true;
  } catch {
    return false;
  }
}

/**
 * Reads the server's reply: JSON lines ({"progress"}, then {"error"} or the header), then the
 * stems in blocks of frames, each [stem][channel][frame] float32 little-endian.
 * @param {ReadableStream<Uint8Array>} body
 * @param {{ onOutput: (output: Output) => void | Promise<void>,
 *   onProgress?: (fraction: number) => void }} handlers
 */
export async function readReply(body, { onOutput, onProgress }) {
  const reader = body.getReader();
  let buffer = new Uint8Array(0);
  let done = false;

  /** Reads until at least `bytes` are buffered, or the stream ends. @param {number} bytes */
  const fill = async bytes => {
    while (buffer.length < bytes && !done) {
      const { value, done: ended } = await reader.read();
      done = ended;
      if (value) {
        const joined = new Uint8Array(buffer.length + value.length);
        joined.set(buffer);
        joined.set(value, buffer.length);
        buffer = joined;
      }
    }
  };

  /** @type {{ stems: string[], channels: number, frames: number, blockFrames: number } | null} */
  let header = null;
  const decoder = new TextDecoder();
  while (!header) {
    let end = buffer.indexOf(10); // newline
    while (end < 0 && !done) {
      await fill(buffer.length + 1);
      end = buffer.indexOf(10);
    }
    if (end < 0) throw new Error('The stems server ended its reply early');
    const message = JSON.parse(decoder.decode(buffer.subarray(0, end)));
    buffer = buffer.slice(end + 1);
    if (message.error) throw new Error(message.error);
    if (typeof message.progress === 'number') onProgress?.(message.progress);
    else header = message;
  }

  const { stems, channels, frames, blockFrames } = header;
  for (let start = 0; start < frames; start += blockFrames) {
    const length = Math.min(blockFrames, frames - start);
    const bytes = stems.length * channels * length * 4;
    await fill(bytes);
    if (buffer.length < bytes) throw new Error('The stems server ended its reply early');
    const samples = new Float32Array(buffer.slice(0, bytes).buffer);
    buffer = buffer.slice(bytes);
    const block = stems.map((_, stem) =>
      Array.from({ length: channels }, (__, channel) => {
        const at = (stem * channels + channel) * length;
        return samples.slice(at, at + length);
      })
    );
    await onOutput({ start, stems: block });
  }
}

/**
 * Separates a track on the server. Aborting `signal` closes the request, which cancels the job.
 * @param {Float32Array[]} channels one or two, at `sampleRate`
 * @param {number} sampleRate
 * @param {{ onOutput: (output: Output) => void | Promise<void>,
 *   onProgress?: (fraction: number) => void, signal?: AbortSignal }} options
 */
export async function separate(channels, sampleRate, { onOutput, onProgress, signal }) {
  const frames = channels[0].length;
  const body = new Float32Array(channels.length * frames);
  channels.forEach((channel, index) => body.set(channel, index * frames));
  const query = new URLSearchParams({
    sampleRate: String(sampleRate),
    channels: String(channels.length)
  });
  const response = await fetch(`${STEMS_ROUTES.separate}?${query}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body,
    signal
  });
  if (!response.ok || !response.body) {
    const detail = await response.json().catch(() => null);
    throw new Error(detail?.error?.message ?? `The stems server answered ${response.status}`);
  }
  await readReply(response.body, { onOutput, onProgress });
}
