/**
 * Local Module - starts the services that keep projects on this device
 *
 * Exports:
 * - init(): register the service worker, ask for persistent storage, open IndexedDB
 * - Storage: persistent storage and the space used on this device
 */
import * as ServiceWorker from './ServiceWorker';
import IndexedDB from './IndexedDB';
import * as Storage from './Storage';

export { Storage };

export const init = async () => {
  ServiceWorker.register();
  // Not awaited: Firefox asks the user, the app does not wait for the answer
  Storage.persist();
  await IndexedDB.init();
};
