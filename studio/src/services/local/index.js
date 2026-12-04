/**
 * Local Module - starts the services that keep projects on this device
 *
 * Exports:
 * - init(): register the service worker, ask for persistent storage, open IndexedDB, remove
 *   what a crash left of an import, start moving audio kept as before
 * - Storage: persistent storage and the space used on this device
 * - MediaMigration: audio kept as before (blobs) moving to its files, and how far it got
 */
import * as ServiceWorker from './ServiceWorker';
import IndexedDB from './IndexedDB';
import * as LocalMedia from './LocalMedia';
import * as MediaMigration from './MediaMigration';
import * as Storage from './Storage';

export { MediaMigration, Storage };

export const init = async () => {
  ServiceWorker.register();
  // Not awaited: Firefox asks the user, the app does not wait for the answer
  Storage.persist();
  await IndexedDB.init();
  // What a crash or a full disk left: files and peaks without a record (ADR 016)
  await LocalMedia.removeOrphans().catch(error =>
    console.warn('[local] Leftover audio files not removed:', error?.message)
  );
  // Audio kept as before, in blobs, moves to its files in the background
  MediaMigration.migrate().catch(error =>
    console.warn('[local] Audio not moved to its new storage:', error?.message)
  );
};
