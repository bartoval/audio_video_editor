import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// Create mock IDB implementation
const createMockIDBRequest = (result = undefined, error = null) => {
  const request = {
    result,
    error,
    onsuccess: null,
    onerror: null
  };

  setTimeout(() => {
    if (error) {
      request.onerror?.();
    } else {
      request.onsuccess?.();
    }
  }, 0);

  return request;
};

const createMockObjectStore = (data = {}) => ({
  get: vi.fn(key => createMockIDBRequest(data[key])),
  getAll: vi.fn(() => createMockIDBRequest(Object.values(data))),
  put: vi.fn(item => createMockIDBRequest(item.key || item.uuid || item.id)),
  delete: vi.fn(() => createMockIDBRequest()),
  clear: vi.fn(() => createMockIDBRequest()),
  index: vi.fn(() => ({
    getAll: vi.fn(value =>
      createMockIDBRequest(Object.values(data).filter(item => item.workspaceUuid === value))
    )
  }))
});

// Like a real IDBTransaction, it completes after its requests have succeeded:
// writes (put) resolve on `oncomplete`, so the mock must fire it.
const createMockTransaction = (stores = {}) => {
  const transaction = {
    oncomplete: null,
    onerror: null,
    onabort: null,
    error: null,
    objectStore: vi.fn(name => stores[name] || createMockObjectStore())
  };

  // Next turn after the requests' own onsuccess (also scheduled with setTimeout 0)
  setTimeout(() => setTimeout(() => transaction.oncomplete?.(), 0), 0);

  return transaction;
};

const createMockDB = (stores = {}) => ({
  transaction: vi.fn((storeNames, mode) => createMockTransaction(stores)),
  objectStoreNames: {
    contains: vi.fn(name => Object.keys(stores).includes(name))
  },
  createObjectStore: vi.fn(() => ({
    createIndex: vi.fn()
  })),
  deleteObjectStore: vi.fn()
});

describe('IndexedDB Service', () => {
  let IndexedDBService;
  let mockDB;
  let mockStores;

  beforeEach(async () => {
    vi.clearAllMocks();
    vi.resetModules();

    // Setup mock stores with data
    mockStores = {
      workspaces: createMockObjectStore({})
    };

    mockDB = createMockDB(mockStores);

    // Mock indexedDB global
    const mockIndexedDB = {
      open: vi.fn(() => {
        const request = {
          result: mockDB,
          error: null,
          onsuccess: null,
          onerror: null,
          onupgradeneeded: null
        };

        setTimeout(() => {
          request.onsuccess?.();
        }, 0);

        return request;
      })
    };

    vi.stubGlobal('indexedDB', mockIndexedDB);

    // Dynamic import to get fresh instance
    const module = await import('../IndexedDB');
    IndexedDBService = module.default;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  describe('isSupported', () => {
    it('should return true when indexedDB is available', () => {
      const instance = IndexedDBService.getInstance();

      expect(instance.isSupported).toBe(true);
    });
  });
});
