/**
 * A test's library on this device as the import leaves it (ADR 016): each buffer's samples as a
 * conformed file in OPFS with its record and peaks, under a project of its own. The mixer
 * engine's reader reads them there; `BufferLoader` is then the loader of both engines.
 */
import IndexedDB from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import { interleave, wavHeader } from '../../src/services/local/TempWav';
import * as Workspace from '../../src/services/workspace';

/**
 * @param {string} uuid - the test's project: it becomes the open one
 * @param {Record<string, AudioBuffer>} library - by audio id, at the project's rate
 */
export async function storeLibrary(uuid, library) {
  Workspace.init(uuid);
  await IndexedDB.init();
  for (const record of await LocalMedia.list(uuid)) await LocalMedia.remove(uuid, record.id);
  for (const [id, buffer] of Object.entries(library)) {
    const channels = Array.from({ length: buffer.numberOfChannels }, (_, c) =>
      buffer.getChannelData(c)
    );
    // A float WAV at the project's rate: its conformed copy is these samples, bit for bit
    const wav = new Blob([
      wavHeader(buffer.length, channels.length, buffer.sampleRate),
      interleave(channels)
    ]);
    await LocalMedia.storeConformed(uuid, id, wav, { kind: 'audio', metadata: { id, name: id } });
  }
}
