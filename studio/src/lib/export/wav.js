// @ts-check

/** Frames written at a time: the mix is never copied whole */
const FRAMES_PER_CHUNK = 48000;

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
 * Write audio as a 16-bit PCM WAV file, a second at a time, and close the stream
 * @param {Pick<AudioBuffer, 'sampleRate' | 'numberOfChannels' | 'length' | 'getChannelData'>} audio
 * @param {WritableStream} writable
 */
export async function writeWav(audio, writable) {
  const { sampleRate, numberOfChannels, length } = audio;
  const channels = Array.from({ length: numberOfChannels }, (_, channel) =>
    audio.getChannelData(channel)
  );
  const writer = writable.getWriter();

  try {
    await writer.write(wavHeader({ sampleRate, numberOfChannels, frames: length }));

    for (let from = 0; from < length; from += FRAMES_PER_CHUNK) {
      const frames = Math.min(FRAMES_PER_CHUNK, length - from);
      const pcm = new Int16Array(frames * numberOfChannels);

      for (let frame = 0; frame < frames; frame++) {
        for (let channel = 0; channel < numberOfChannels; channel++) {
          const sample = Math.max(-1, Math.min(1, channels[channel][from + frame]));
          pcm[frame * numberOfChannels + channel] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
        }
      }

      // WAV is little-endian, as is every platform browsers run on
      await writer.write(new Uint8Array(pcm.buffer));
    }

    await writer.close();
  } catch (error) {
    await writer.abort(error).catch(() => {});
    throw error;
  }
}
