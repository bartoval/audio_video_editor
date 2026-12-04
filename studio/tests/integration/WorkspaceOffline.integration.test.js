import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import IndexedDB, { STORES } from '../../src/services/local/IndexedDB';
import * as LocalMedia from '../../src/services/local/LocalMedia';
import * as Api from '../../src/services/api';
import * as Workspace from '../../src/services/workspace';
import { on } from '../../src/services/EventService';
import { discardOldUiState } from '../../src/store';
import { audioBufferToWavBlob } from '../../src/lib/audio/utils/AudioBufferSerializer';
import { renderId } from '../../src/lib/audio/renderId';
import { createClip } from '../../src/project';

vi.mock('../../src/services/EventService', () => ({
  on: vi.fn(() => () => {}),
  off: vi.fn(),
  connect: vi.fn(),
  emitLocal: vi.fn()
}));
vi.mock('../../src/services/ErrorHandler', () => ({ default: { handle: vi.fn() } }));
// A saved project: its document (ADR 008) marked with a label to tell saves apart
const snapshot = label => ({
  project: { version: 2, label, video: null, bpm: 120, rows: [], clips: {}, markers: [] }
});
const backup = label => Api.backup(snapshot(label).project);

/** Open the database as the version before v8 left it, with what server sync kept */
async function openVersion7(records) {
  // Deleting the database closes the app's connection (its onversionchange)
  await new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('audio-video-sync');
    request.onsuccess = resolve;
    request.onerror = () => reject(request.error);
  });
  const db = await new Promise((resolve, reject) => {
    const request = indexedDB.open('audio-video-sync', 7);
    request.onupgradeneeded = () => {
      const created = request.result;
      created.createObjectStore('workspaces', { keyPath: 'uuid' });
      created.createObjectStore('pendingSync', { keyPath: 'id' });
      created
        .createObjectStore('localMedia', { keyPath: 'key' })
        .createIndex('workspaceUuid', 'workspaceUuid', { unique: false });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
  const transaction = db.transaction(Object.keys(records), 'readwrite');
  for (const [store, items] of Object.entries(records)) {
    for (const item of items) transaction.objectStore(store).put(item);
  }
  await new Promise(resolve => (transaction.oncomplete = resolve));
  db.close();
}

describe('Local projects', () => {
  beforeEach(async () => {
    Workspace.init('first');
    on.mockClear();
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('No server')));
    await IndexedDB.init();
    for (const store of [STORES.WORKSPACES, STORES.LOCAL_MEDIA]) {
      await IndexedDB.getInstance().clear(store);
    }
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('drops the renders the saved project no longer plays when it opens', async () => {
    const clip = createClip({
      id: 'a',
      rowId: 'r',
      audioId: 'song.wav',
      source: { start: 0, end: 2 },
      stretch: 1.5
    });
    const used = renderId({ audioId: 'song.wav', start: 0, end: 2, stretch: 1.5, pitch: 0 });
    const earlier = renderId({ audioId: 'song.wav', start: 0, end: 2, stretch: 1.2, pitch: 0 });
    for (const [uuid, id] of [
      ['first', used],
      ['first', earlier],
      ['second', earlier]
    ]) {
      await LocalMedia.store(uuid, id, new Blob(['render']), { filename: id }, 'derived');
    }
    await Api.backup({ ...snapshot('stretched').project, clips: { a: clip } });

    await Api.load();

    expect(await LocalMedia.get('first', used)).toBeTruthy();
    expect(await LocalMedia.get('first', earlier)).toBeUndefined();
    expect(await LocalMedia.get('second', earlier)).toBeTruthy();
  });

  it('creates, saves and reloads locally, without asking any server', async () => {
    const project = await Api.createProject('Local project');
    Workspace.init(project.uuid);
    await backup('old');
    await backup('latest');
    window.dispatchEvent(new Event('online'));
    expect(await Api.load()).toEqual({ ...snapshot('latest'), hasVideo: false });
    expect((await Api.getProjects())[0].title).toBe('Local project');
    expect(fetch).not.toHaveBeenCalled();
    expect(on).not.toHaveBeenCalled();
  });

  it('keeps the video apart from Save: the project opens with it until it is deleted', async () => {
    const created = await Api.createProject('Video');
    Workspace.init(created.uuid);
    await backup('saved');

    await IndexedDB.saveWorkspace(created.uuid, { videoInfo: { localMediaId: 'v.mp4' } });
    expect(await Api.load()).toEqual({ ...snapshot('saved'), hasVideo: true });

    await backup('resaved');
    expect(await Api.load()).toEqual({ ...snapshot('resaved'), hasVideo: true });

    await IndexedDB.saveWorkspace(created.uuid, { videoInfo: null });
    expect(await Api.load()).toEqual({ ...snapshot('resaved'), hasVideo: false });
  });

  it('imports audio without the browser decoding it, and keeps the original file locally', async () => {
    const buffer = new AudioBuffer({ length: 8000, sampleRate: 8000, numberOfChannels: 1 });
    const file = new File([audioBufferToWavBlob(buffer)], 'Song.wav', { type: 'audio/wav' });
    const decode = vi.spyOn(BaseAudioContext.prototype, 'decodeAudioData');
    const stages = vi.fn();

    const result = await LocalMedia.importAudio(file, 'first', stages);

    expect(result.metadata.duration).toBeCloseTo(1000);
    expect(stages.mock.calls.map(([stage]) => stage)).toEqual(['decoding', 'saving']);
    expect(decode).not.toHaveBeenCalled();
    const saved = await LocalMedia.audioFile('first', result.file);
    expect(new Uint8Array(await saved.arrayBuffer())).toEqual(
      new Uint8Array(await file.arrayBuffer())
    );
    expect(fetch).not.toHaveBeenCalled();
  });

  it('rejects unreadable audio without adding a broken library item', async () => {
    const file = new File(['not audio'], 'Broken.wav', { type: 'audio/wav' });
    await expect(LocalMedia.importAudio(file, 'first')).rejects.toThrow('cannot decode');
    expect(await LocalMedia.list('first')).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('leaves the last save as it was when a save cannot be committed', async () => {
    await IndexedDB.saveWorkspace('first', snapshot('before'));
    vi.spyOn(IDBObjectStore.prototype, 'put').mockImplementation(function () {
      this.transaction.abort();
    });
    await expect(backup('unsaved')).rejects.toThrow();
    vi.restoreAllMocks();
    expect((await IndexedDB.getWorkspace('first')).project.label).toBe('before');
  });

  it('deletes a project and its files from this device, and drops UI records of older versions', async () => {
    await IndexedDB.saveWorkspace('first', { title: 'Project', ...snapshot('saved') });
    await IndexedDB.getInstance().put(STORES.WORKSPACES, {
      uuid: 'ui:first:timeline',
      data: { selection: 'clip' }
    });
    expect(await Api.getProjects()).toHaveLength(1);
    await discardOldUiState();
    expect(await IndexedDB.getInstance().get(STORES.WORKSPACES, 'ui:first:timeline')).toBeFalsy();
    await LocalMedia.store('first', 'song.wav', new Blob(['original']), { filename: 'Song.wav' });
    await Api.deleteProject('first');
    expect(await LocalMedia.get('first', 'song.wav')).toBeUndefined();
    expect(await IndexedDB.getWorkspace('first')).toBeUndefined();
    expect(await Api.getProjects()).toEqual([]);
    expect(fetch).not.toHaveBeenCalled();
  });

  it('keeps the projects of an older version, without what server sync kept or the video URLs', async () => {
    const kept = { title: 'Kept', ...snapshot('saved') };
    const videoUrl = '/api/v1/workspaces/kept/video/file';
    await openVersion7({
      workspaces: [
        {
          uuid: 'kept',
          ...kept,
          video: videoUrl,
          isVideoLoaded: true,
          videoInfo: {
            id: 'v.mp4',
            localMediaId: 'v.mp4',
            duration: 1000,
            urls: { file: videoUrl }
          },
          serverSynced: true,
          syncedVideoId: null,
          localRevision: 3
        },
        { uuid: 'remote', title: 'Remote video', ...snapshot('saved'), video: '/remote' },
        { uuid: 'gone', title: 'Deleted', ...snapshot('old'), deleted: true }
      ],
      pendingSync: [{ id: 'op', type: 'backup', uuid: 'kept', data: snapshot('saved') }],
      localMedia: [
        {
          key: 'kept:song.wav',
          workspaceUuid: 'kept',
          id: 'song.wav',
          kind: 'audio',
          blob: new Blob(['original']),
          metadata: { name: 'Song' },
          synced: true,
          deleted: false
        },
        {
          key: 'kept:old.wav',
          workspaceUuid: 'kept',
          id: 'old.wav',
          kind: 'audio',
          blob: null,
          deleted: true,
          synced: true
        }
      ]
    });

    const db = await IndexedDB.init();

    expect(db.objectStoreNames.contains('pendingSync')).toBe(false);
    const workspace = await IndexedDB.getWorkspace('kept');
    expect(workspace).toEqual({
      uuid: 'kept',
      ...kept,
      videoInfo: { localMediaId: 'v.mp4', duration: 1000 }
    });
    // Its video was only on the server: the project still asks for the file
    expect((await IndexedDB.getWorkspace('remote')).videoInfo).toEqual({});
    expect(await IndexedDB.getWorkspace('gone')).toBeUndefined();
    expect(await Api.savedProject('kept')).toEqual(snapshot('saved'));
    const media = await LocalMedia.list('kept');
    expect(media.map(record => record.id)).toEqual(['song.wav']);
    expect(media[0]).not.toHaveProperty('synced');
    expect(media[0]).not.toHaveProperty('deleted');
    expect(await media[0].blob.text()).toBe('original');
  });
});
