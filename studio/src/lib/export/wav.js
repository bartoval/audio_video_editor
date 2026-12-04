// @ts-check

/**
 * Header of a 16-bit PCM WAV file
 * @param {{ sampleRate: number, numberOfChannels: number, frames: number }} format
 * @returns {Uint8Array<ArrayBuffer>}
 */
export function wavHeader({ sampleRate, numberOfChannels, frames }) {
  const blockAlign = numberOfChannels * 2;
  const dataSize = frames * blockAlign;
  const view = new DataView(new ArrayBuffer(44));
  const text = (offset, value) =>
    [...value].forEach((char, index) => view.setUint8(offset + index, char.charCodeAt(0)));

  text(0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numberOfChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, sampleRate * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  text(36, 'data');
  view.setUint32(40, dataSize, true);

  return new Uint8Array(view.buffer);
}

/**
 * Write audio handed on in pieces as a 16-bit PCM WAV file, each piece as it comes, and close
 * the stream: the whole audio is never in memory
 * @param {AsyncIterable<Float32Array[]> | Iterable<Float32Array[]>} pieces - each its channels,
 *   of the same length
 * @param {WritableStream} writable
 * @param {{ sampleRate: number, numberOfChannels: number, frames: number }} format - frames: of
 *   all the pieces, for the header
 */
export async function writeWav(pieces, writable, format) {
  const { numberOfChannels, frames } = format;
  const writer = writable.getWriter();

  try {
    await writer.write(wavHeader(format));

    let written = 0;
    for await (const channels of pieces) {
      const length = channels[0].length;
      const pcm = new Int16Array(length * numberOfChannels);

      for (let frame = 0; frame < length; frame++) {
        for (let channel = 0; channel < numberOfChannels; channel++) {
          const sample = Math.max(-1, Math.min(1, channels[channel][frame]));
          pcm[frame * numberOfChannels + channel] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        }
      }

      // WAV is little-endian, as is every platform browsers run on
      await writer.write(new Uint8Array(pcm.buffer));
      written += length;
    }
    if (written !== frames) throw new Error(`The WAV has ${written} frames, not ${frames}`);

    await writer.close();
  } catch (error) {
    await writer.abort(error).catch(() => {});
    throw error;
  }
}
