/**
 * Local Module - starts the services that keep projects on this device
 *
 * Exports:
 * - init(): register the service worker, ask for persistent storage, open IndexedDB, remove
 *   what a crash left of an import
 * - Storage: persistent storage and the space used on this device
 */
import * as ServiceWorker from './ServiceWorker';
import IndexedDB from './IndexedDB';
import * as LocalMedia from './LocalMedia';
import * as Storage from './Storage';

export { Storage };

export const init = async () => {
  ServiceWorker.register();
  // Not awaited: Firefox asks the user, the app does not wait for the answer
  Storage.persist();
  await IndexedDB.init();
  // What a crash or a full disk left: files and peaks without a record (ADR 016)
  await LocalMedia.removeOrphans().catch(error =>
    console.warn('[local] Leftover audio files not removed:', error?.message)
  );
};
