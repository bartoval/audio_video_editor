import { describe, it, expect, vi, beforeEach } from 'vitest';

const stores = vi.hoisted(() => new Map());
const workspaces = vi.hoisted(() => []);
const saveWorkspace = vi.hoisted(() => vi.fn(async () => {}));

vi.mock('../IndexedDB', () => {
  const records = store => stores.get(store) ?? [];

  return {
    STORES: {
      LOCAL_MEDIA: 'localMedia',
      WAVEFORM_PEAKS: 'waveformPeaks',
      VIDEO_THUMBS: 'videoThumbs'
    },
    default: {
      getAllWorkspaces: async () => workspaces,
      saveWorkspace,
      getInstance: () => ({
        getAll: async store => records(store),
        getByIndex: async (store, _index, uuid) =>
          records(store).filter(record => record.workspaceUuid === uuid),
        delete: async (store, key) =>
          stores.set(
            store,
            records(store).filter(record => record.key !== key)
          ),
        clear: async store => stores.delete(store)
      })
    }
  };
});

vi.mock('../LocalMedia', async () => ({
  list: async uuid => (stores.get('localMedia') ?? []).filter(r => r.workspaceUuid === uuid),
  remove: vi.fn(async () => {}),
  recordBytes: (await vi.importActual('../LocalMedia')).recordBytes
}));

vi.mock('../Renders', () => ({
  dropRendersNotPlaying: vi.fn(async () => 0),
  dropUnusedRenders: vi.fn(async () => 0)
}));

import * as LocalMedia from '../LocalMedia';
import { createProject, createClip } from '../../../project/model';
import { dropRendersNotPlaying, dropUnusedRenders } from '../Renders';
import { usage, unusedAudio, clearCaches, clearProjectCaches, deleteFile } from '../StorageUsage';

const blob = size => new Blob([new Uint8Array(size)]);
const media = (uuid, id, kind, size, name = id) => ({
  key: `${uuid}:${id}`,
  workspaceUuid: uuid,
  id,
  kind,
  blob: blob(size),
  metadata: { name }
});
const clip = (id, audioId) => createClip({ id, rowId: 'r', audioId, source: { start: 0, end: 1 } });
const project = clips => ({
  ...createProject(),
  rows: [{ id: 'r' }],
  clips: Object.fromEntries(clips.map(item => [item.id, item]))
});

describe('StorageUsage', () => {
  beforeEach(() => {
    stores.clear();
    workspaces.length = 0;
    vi.clearAllMocks();
  });

  describe('usage', () => {
    it('measures each project file by file, with the clips that play each audio', async () => {
      workspaces.push({ uuid: 'open', title: 'Open' }, { uuid: 'closed', title: 'Closed' });
      stores.set('localMedia', [
        media('open', 'a.wav', 'audio', 100, 'Song'),
        // Moved to its files (ADR 016): the original and the conformed copy, no blob
        {
          ...media('open', 'b.wav', 'audio', 0, 'Drums'),
          blob: undefined,
          media: { originalBytes: 100, conformedBytes: 200 }
        },
        { ...media('open', 'r1', 'derived', 0), blob: undefined, media: { conformedBytes: 50 } },
        media('closed', 'v.mp4', 'video', 1000, 'Clip'),
        media('closed', 'c.wav', 'audio', 10)
      ]);
      stores.set('waveformPeaks', [{ key: 'open:a.wav', workspaceUuid: 'open', data: blob(7) }]);
      stores.set('videoThumbs', [
        { key: 'closed:v.mp4', workspaceUuid: 'closed', images: [blob(5)] }
      ]);
      // The open project as it is now: two clips play a.wav
      const open = { uuid: 'open', project: project([clip('1', 'a.wav'), clip('2', 'a.wav')]) };
      // The closed one as saved: one clip plays c.wav
      const readSaved = vi.fn(async () => ({ project: project([clip('3', 'c.wav')]) }));

      const projects = await usage(open, readSaved);

      expect(readSaved).toHaveBeenCalledWith('closed');
      expect(projects).toEqual([
        {
          uuid: 'closed',
          title: 'Closed',
          isOpen: false,
          files: [
            { id: 'v.mp4', kind: 'video', name: 'Clip', size: 1000, clips: 0 },
            { id: 'c.wav', kind: 'audio', name: 'c.wav', size: 10, clips: 1 }
          ],
          caches: 5,
          total: 1015
        },
        {
          uuid: 'open',
          title: 'Open',
          isOpen: true,
          files: [
            { id: 'b.wav', kind: 'audio', name: 'Drums', size: 300, clips: 0 },
            { id: 'a.wav', kind: 'audio', name: 'Song', size: 100, clips: 2 }
          ],
          caches: 57,
          total: 457
        }
      ]);
      expect(unusedAudio(projects)).toEqual([{ uuid: 'open', file: projects[1].files[0] }]);
    });
  });

  it('clears every cache, keeping the renders the open project plays', async () => {
    const open = { uuid: 'open', project: project([]) };
    stores.set('waveformPeaks', [{ key: 'x', workspaceUuid: 'open' }]);

    await clearCaches(open);

    expect(dropRendersNotPlaying).toHaveBeenCalledWith('open', open.project);
    expect(stores.has('waveformPeaks')).toBe(false);
  });

  describe('clearProjectCaches', () => {
    beforeEach(() => {
      stores.set('localMedia', [
        media('closed', 'a.wav', 'audio', 10),
        media('closed', 'r1', 'derived', 10),
        media('other', 'r2', 'derived', 10)
      ]);
      stores.set('waveformPeaks', [
        { key: 'closed:a.wav', workspaceUuid: 'closed' },
        { key: 'other:x', workspaceUuid: 'other' }
      ]);
      stores.set('videoThumbs', [{ key: 'closed:v', workspaceUuid: 'closed' }]);
    });

    it('drops every render and stored cache of a closed project, and nothing else', async () => {
      await clearProjectCaches('closed', { uuid: 'open', project: project([]) });

      expect(stores.get('localMedia').map(record => record.key)).toEqual([
        'closed:a.wav',
        'other:r2'
      ]);
      expect(stores.get('waveformPeaks').map(record => record.key)).toEqual(['other:x']);
      expect(stores.get('videoThumbs')).toEqual([]);
    });

    it('keeps the renders the open project plays', async () => {
      const open = { uuid: 'closed', project: project([]) };
      await clearProjectCaches('closed', open);

      expect(dropUnusedRenders).toHaveBeenCalledWith('closed', open.project);
      expect(stores.get('localMedia')).toHaveLength(3);
    });
  });

  describe('deleteFile', () => {
    it('deletes an audio file', async () => {
      await deleteFile('p', { id: 'a.wav', kind: 'audio', name: 'a', size: 1, clips: 0 });

      expect(LocalMedia.remove).toHaveBeenCalledWith('p', 'a.wav');
      expect(saveWorkspace).not.toHaveBeenCalled();
    });

    it('leaves the project without a video when its video goes', async () => {
      await deleteFile('p', { id: 'v.mp4', kind: 'video', name: 'v', size: 1, clips: 0 });

      expect(saveWorkspace).toHaveBeenCalledWith('p', { videoInfo: null });
      expect(LocalMedia.remove).toHaveBeenCalledWith('p', 'v.mp4');
    });
  });
});
