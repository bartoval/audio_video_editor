// @ts-check

/**
 * VideoThumbs - stores the thumbnail strip of each local video, so the
 * timeline draws it without decoding the video again.
 *
 * A strip is derived data: thumbnails every `interval` seconds, all the same
 * size. When missing it is decoded again from the video.
 */

import IndexedDB, { STORES } from './IndexedDB';

/**
 * @typedef {Object} ThumbStrip
 * @property {number} interval - seconds between thumbnails
 * @property {number} width
 * @property {number} height
 * @property {Blob[]} images - image i shows time i * interval
 */

const keyFor = (/** @type {string} */ uuid, /** @type {string} */ id) => `${uuid}:${id}`;
const db = () => IndexedDB.getInstance();

/**
 * @param {string} uuid
 * @param {string} id - local media id of the video
 * @returns {Promise<ThumbStrip | null>}
 */
export async function get(uuid, id) {
  try {
    const record = await db().get(STORES.VIDEO_THUMBS, keyFor(uuid, id));
    if (!record?.images?.length) return null;

    const { interval, width, height, images } = record;
    return { interval, width, height, images };
  } catch {
    return null;
  }
}

/**
 * @param {string} uuid
 * @param {string} id
 * @param {ThumbStrip} strip
 */
export async function save(uuid, id, strip) {
  try {
    await db().put(STORES.VIDEO_THUMBS, {
      key: keyFor(uuid, id),
      workspaceUuid: uuid,
      id,
      ...strip
    });
  } catch (error) {
    // Derived data: the strip is decoded again next time
    console.warn('[VideoThumbs] Not saved:', /** @type {Error} */ (error).message);
  }
}

/**
 * @param {string} uuid
 * @param {string} id
 */
export async function remove(uuid, id) {
  await db().delete(STORES.VIDEO_THUMBS, keyFor(uuid, id));
}
