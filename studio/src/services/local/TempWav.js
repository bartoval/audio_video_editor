// @ts-check
/**
 * Float32 WAV files written a stretch at a time to a temporary folder of the origin private file
 * system (OPFS), so a long result never sits whole in memory.
 */

const FOLDER = 'tmp';
const HEADER_BYTES = 44;

/**
 * A 44-byte WAV header for IEEE float samples.
 * @param {number} frames samples per channel
 * @param {number} channels
 * @param {number} sampleRate
 */
export function wavHeader(frames, channels, sampleRate) {
  const dataBytes = frames * channels * 4;
  const header = new DataView(new ArrayBuffer(HEADER_BYTES));
  const text = (/** @type {number} */ at, /** @type {string} */ value) =>
    [...value].forEach((character, index) => header.setUint8(at + index, character.charCodeAt(0)));
  text(0, 'RIFF');
  header.setUint32(4, 36 + dataBytes, true);
  text(8, 'WAVE');
  text(12, 'fmt ');
  header.setUint32(16, 16, true);
  header.setUint16(20, 3, true); // IEEE float
  header.setUint16(22, channels, true);
  header.setUint32(24, sampleRate, true);
  header.setUint32(28, sampleRate * channels * 4, true);
  header.setUint16(32, channels * 4, true);
  header.setUint16(34, 32, true);
  text(36, 'data');
  header.setUint32(40, dataBytes, true);
  return new Uint8Array(header.buffer);
}

/**
 * Interleaves one stretch of planar channels.
 * @param {Float32Array[]} channels same length each
 */
export function interleave(channels) {
  const frames = channels[0].length;
  const samples = new Float32Array(frames * channels.length);
  channels.forEach((channel, index) => {
    for (let frame = 0; frame < frames; frame++)
      samples[frame * channels.length + index] = channel[frame];
  });
  return samples;
}

/**
 * Starts a float32 WAV file in OPFS; write() appends stretches, finish() completes the header and
 * returns the file, remove() deletes it.
 * @param {string} name
 * @param {number} channels
 * @param {number} sampleRate
 */
export async function createTempWav(name, channels, sampleRate) {
  const root = await navigator.storage.getDirectory();
  const folder = await root.getDirectoryHandle(FOLDER, { create: true });
  const handle = await folder.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(new Uint8Array(HEADER_BYTES)); // the header is written last, once the length is known
  let frames = 0;
  return {
    /** @param {Float32Array[]} stretch one array per channel */
    async write(stretch) {
      await writable.write(interleave(stretch));
      frames += stretch[0].length;
    },
    async finish() {
      await writable.write({
        type: 'write',
        position: 0,
        data: wavHeader(frames, channels, sampleRate)
      });
      await writable.close();
      return handle.getFile();
    },
    async remove() {
      await writable.abort().catch(() => {});
      await folder.removeEntry(name).catch(() => {});
    }
  };
}

/** Deletes every temporary file left by earlier work. */
export async function clearTempFiles() {
  const root = await navigator.storage.getDirectory();
  await root.removeEntry(FOLDER, { recursive: true }).catch(() => {});
}
