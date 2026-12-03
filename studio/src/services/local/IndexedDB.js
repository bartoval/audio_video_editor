/**
 * IndexedDB - the data kept on this device
 *
 * Stores:
 * - workspaces: Projects: title, saved project, and the video file's facts (videoInfo)
 * - localMedia: Audio and video files, and renders
 * - waveformPeaks: Min/max summaries of audio files, so waveforms draw without decoding
 * - videoThumbs: Thumbnail strips of local videos, so the timeline draws without decoding
 */

const DB_NAME = 'audio-video-sync';
const DB_VERSION = 9;

// Store names
const STORES = {
  WORKSPACES: 'workspaces',
  LOCAL_MEDIA: 'localMedia',
  WAVEFORM_PEAKS: 'waveformPeaks',
  VIDEO_THUMBS: 'videoThumbs'
};

/** What server sync kept in the records, until v8 */
const SYNC_FIELDS = {
  workspace: ['serverSynced', 'syncedVideoId', 'serverDeleted', 'localRevision', 'audioLibrary'],
  media: ['synced']
};

/**
 * A record without what was kept only for server sync, or null when it was kept deleted
 * @param {string[]} fields
 * @returns {(record: object) => object | null}
 */
const withoutSyncData = fields => record => {
  if (record.deleted) return null;
  const kept = { ...record };
  for (const field of [...fields, 'deleted']) delete kept[field];
  return kept;
};

/**
 * A project known by its `videoInfo` alone: the saved `video` URL and `isVideoLoaded` only
 * repeated it, and its URLs pointed at the server. A project whose video was never on this
 * device keeps an empty `videoInfo`, so it still asks to import the file again.
 * @param {Record<string, any>} record
 */
const withVideoInfoOnly = ({ video, isVideoLoaded: _loaded, videoInfo, ...record }) => {
  if (!videoInfo) return { ...record, videoInfo: video ? {} : null };
  const { urls: _urls, id: _id, ...info } = videoInfo;
  return { ...record, videoInfo: info };
};

/**
 * Rewrite every record of a store in one pass; a change that returns null deletes the record
 * @param {IDBObjectStore} store
 * @param {Array<(record: any) => any>} changes
 */
const migrateRecords = (store, changes) => {
  if (!changes.length) return;
  store.openCursor().onsuccess = event => {
    const cursor = event.target.result;
    if (!cursor) return;
    const record = changes.reduce((current, change) => current && change(current), cursor.value);
    if (record) cursor.update(record);
    else cursor.delete();
    cursor.continue();
  };
};

class IndexedDBService {
  static #instance = null;
  #db = null;
  #isSupported = 'indexedDB' in window;

  // Static API

  static getInstance() {
    if (!IndexedDBService.#instance) {
      IndexedDBService.#instance = new IndexedDBService();
    }

    return IndexedDBService.#instance;
  }

  static async init() {
    return IndexedDBService.getInstance().init();
  }

  // Workspaces
  static async getWorkspace(uuid) {
    return IndexedDBService.getInstance().get(STORES.WORKSPACES, uuid);
  }

  static async getAllWorkspaces() {
    return IndexedDBService.getInstance().getAll(STORES.WORKSPACES);
  }

  static async saveWorkspace(uuid, data) {
    return IndexedDBService.getInstance().writeWorkspace(uuid, data);
  }

  static async deleteWorkspace(uuid) {
    return IndexedDBService.getInstance().delete(STORES.WORKSPACES, uuid);
  }

  // Instance API

  /**
   * Merge `data` into the project's record, in one transaction
   * @param {string} uuid
   * @param {object} data
   */
  async writeWorkspace(uuid, data) {
    await this.#ensureDb();

    return new Promise((resolve, reject) => {
      const transaction = this.#db.transaction(STORES.WORKSPACES, 'readwrite');
      const workspaces = transaction.objectStore(STORES.WORKSPACES);
      let result;

      transaction.oncomplete = () => resolve(result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Local save aborted'));

      const request = workspaces.get(uuid);
      request.onsuccess = () => {
        result = { ...request.result, ...data, uuid, updatedAt: Date.now() };
        workspaces.put(result);
      };
    });
  }

  async init() {
    if (!this.#isSupported) {
      return null;
    }

    if (this.#db) {
      return this.#db;
    }

    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, DB_VERSION);

      request.onerror = () => reject(request.error);

      request.onsuccess = () => {
        this.#db = request.result;

        // Handle version change (another tab upgraded the DB)
        this.#db.onversionchange = () => {
          this.#db.close();
          this.#db = null;
        };

        resolve(this.#db);
      };

      request.onblocked = () => {
        console.warn('[IndexedDB] Database upgrade blocked - close other tabs');
      };

      request.onupgradeneeded = event => {
        const db = event.target.result;

        // User-imported originals are documents, never evictable cache entries.
        if (!db.objectStoreNames.contains(STORES.LOCAL_MEDIA)) {
          const store = db.createObjectStore(STORES.LOCAL_MEDIA, { keyPath: 'key' });
          store.createIndex('workspaceUuid', 'workspaceUuid', { unique: false });
        }

        // Workspaces store
        if (!db.objectStoreNames.contains(STORES.WORKSPACES)) {
          db.createObjectStore(STORES.WORKSPACES, { keyPath: 'uuid' });
        }

        // Remove old projects store if exists
        if (db.objectStoreNames.contains('projects')) {
          db.deleteObjectStore('projects');
        }

        // v7: audio lives in localMedia; the old audio cache goes
        if (db.objectStoreNames.contains('audioBlobs')) {
          db.deleteObjectStore('audioBlobs');
        }

        // Waveform peaks store (v5): derived data, rebuilt from the audio when missing
        if (!db.objectStoreNames.contains(STORES.WAVEFORM_PEAKS)) {
          const peaksStore = db.createObjectStore(STORES.WAVEFORM_PEAKS, { keyPath: 'key' });
          peaksStore.createIndex('workspaceUuid', 'workspaceUuid', { unique: false });
        }

        // Video thumbnails store (v6): derived data, decoded again from the video when missing
        if (!db.objectStoreNames.contains(STORES.VIDEO_THUMBS)) {
          const thumbsStore = db.createObjectStore(STORES.VIDEO_THUMBS, { keyPath: 'key' });
          thumbsStore.createIndex('workspaceUuid', 'workspaceUuid', { unique: false });
        }

        // v8: no server sync (ADR 010). Its queue only repeated what the project records
        // hold; projects and files deleted on this device were kept for the server to delete
        // its copy, and its bookkeeping goes from the rest.
        // v9: the project's video is known by its videoInfo alone.
        const { oldVersion } = event;
        const { transaction } = event.target;
        if (oldVersion < 8 && db.objectStoreNames.contains('pendingSync')) {
          db.deleteObjectStore('pendingSync');
        }
        migrateRecords(transaction.objectStore(STORES.WORKSPACES), [
          ...(oldVersion < 8 ? [withoutSyncData(SYNC_FIELDS.workspace)] : []),
          ...(oldVersion < 9 ? [withVideoInfoOnly] : [])
        ]);
        migrateRecords(
          transaction.objectStore(STORES.LOCAL_MEDIA),
          oldVersion < 8 ? [withoutSyncData(SYNC_FIELDS.media)] : []
        );
      };
    });
  }

  async get(storeName, key) {
    await this.#ensureDb();

    return new Promise((resolve, reject) => {
      const transaction = this.#db.transaction(storeName, 'readonly');
      const store = transaction.objectStore(storeName);
      const request = store.get(key);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  }

  async getAll(storeName) {
    await this.#ensureDb();

    return new Promise((resolve, reject) => {
      const transaction = this.#db.transaction(storeName, 'readonly');
      const store = transaction.objectStore(storeName);
      const request = store.getAll();

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || []);
    });
  }

  async put(storeName, data) {
    await this.#ensureDb();

    return new Promise((resolve, reject) => {
      const transaction = this.#db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = store.put(data);

      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error || new Error('Local write aborted'));
      transaction.oncomplete = () => resolve(request.result);
    });
  }

  async delete(storeName, key) {
    await this.#ensureDb();

    return new Promise((resolve, reject) => {
      const transaction = this.#db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = store.delete(key);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
  }

  async clear(storeName) {
    await this.#ensureDb();

    return new Promise((resolve, reject) => {
      const transaction = this.#db.transaction(storeName, 'readwrite');
      const store = transaction.objectStore(storeName);
      const request = store.clear();

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve();
    });
  }

  /**
   * Get all records matching an index value
   * @param {string} storeName - Store name
   * @param {string} indexName - Index name
   * @param {*} value - Value to match
   * @returns {Promise<Array>} Matching records
   */
  async getByIndex(storeName, indexName, value) {
    await this.#ensureDb();

    return new Promise((resolve, reject) => {
      const transaction = this.#db.transaction(storeName, 'readonly');
      const store = transaction.objectStore(storeName);
      const index = store.index(indexName);
      const request = index.getAll(value);

      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result || []);
    });
  }

  async #ensureDb() {
    if (!this.#db) {
      await this.init();
    }
  }

  // Public Getters

  get isSupported() {
    return this.#isSupported;
  }
}

export default IndexedDBService;
export { STORES };
