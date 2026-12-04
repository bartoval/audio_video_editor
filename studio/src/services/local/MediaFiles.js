// @ts-check

/**
 * Audio files on this device (ADR 016, section 2), in the origin private file system (OPFS): a
 * folder per audio, audio/<project>/<id>/, with `original` (the file as imported, when it is
 * kept) and `conformed` (float32, interleaved, at the project's rate). Its IndexedDB record holds
 * the facts and is written after the files, so a record never exists without its files; files
 * without a record (a crash, a full disk) are removed when the app starts. Usable in a worker.
 */

export const ROOT = 'audio';
export const ORIGINAL = 'original';
export const CONFORMED = 'conformed';
/** Held (shared) while files are written; the clean-up takes it alone, or waits for next time */
export const WRITE_LOCK = 'studio-media-write';

/** @param {DOMException | Error} error */
const notFound = error => error?.name === 'NotFoundError';

/** @param {boolean} create */
const root = async create =>
  (await navigator.storage.getDirectory()).getDirectoryHandle(ROOT, { create });

/**
 * An audio's folder
 * @param {string} uuid - its project
 * @param {string} id
 * @param {boolean} [create]
 */
export async function folder(uuid, id, create = false) {
  const project = await (await root(create)).getDirectoryHandle(uuid, { create });
  return project.getDirectoryHandle(id, { create });
}

/**
 * One of an audio's files
 * @param {string} uuid
 * @param {string} id
 * @param {string} name - ORIGINAL or CONFORMED
 * @returns {Promise<File>}
 */
export async function file(uuid, id, name) {
  return (await (await folder(uuid, id)).getFileHandle(name)).getFile();
}

/**
 * Frames of a conformed copy, planar: all of them, or [start, end)
 * @param {string} uuid
 * @param {string} id
 * @param {number} channels
 * @param {{ start?: number, end?: number }} [range] - frames
 * @returns {Promise<Float32Array<ArrayBuffer>[]>}
 */
export async function readConformed(uuid, id, channels, { start = 0, end = Infinity } = {}) {
  const conformed = await file(uuid, id, CONFORMED);
  const frameBytes = channels * 4;
  const last = Math.min(end, conformed.size / frameBytes);
  const bytes = await conformed.slice(start * frameBytes, last * frameBytes).arrayBuffer();
  const interleaved = new Float32Array(bytes);
  const frames = interleaved.length / channels;
  const planes = Array.from({ length: channels }, () => new Float32Array(frames));
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < channels; c++) planes[c][i] = interleaved[i * channels + c];
  }
  return planes;
}

/**
 * Delete an audio's files; nothing to delete is fine
 * @param {string} uuid
 * @param {string} id
 */
export async function remove(uuid, id) {
  try {
    const project = await (await root(false)).getDirectoryHandle(uuid);
    await project.removeEntry(id, { recursive: true });
  } catch (error) {
    if (!notFound(error)) throw error;
  }
}

/**
 * Delete the folders no record knows (left by a crash or a full disk), unless files are being
 * written now (another tab importing): then next time
 * @param {(uuid: string, id: string) => boolean} known - whether a record has this audio
 * @returns {Promise<number>} folders deleted
 */
export async function removeOrphans(known) {
  return navigator.locks.request(WRITE_LOCK, { ifAvailable: true }, async lock => {
    if (!lock) return 0;
    let removed = 0;
    const audio = await root(false).catch(error => {
      if (notFound(error)) return null;
      throw error;
    });
    if (!audio) return 0;
    // entries() is typed in lib.dom.asynciterable, which this project's lib does not include
    for await (const [uuid, project] of /** @type {any} */ (audio).entries()) {
      if (project.kind !== 'directory') continue;
      for await (const [id] of project.entries()) {
        if (known(uuid, id)) continue;
        await project.removeEntry(id, { recursive: true });
        removed++;
      }
    }
    return removed;
  });
}
