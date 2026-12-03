import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createClip, createProject } from '../../../project/model';
import { renderId } from '../../../lib/audio/renderId';

const records = new Map();

vi.mock('../IndexedDB', () => ({
  STORES: { LOCAL_MEDIA: 'localMedia' },
  default: {
    getInstance: () => ({
      delete: vi.fn(async (_store, key) => records.delete(key)),
      getAll: async () => [...records.values()]
    })
  }
}));
vi.mock('../LocalMedia', () => ({
  list: vi.fn(async uuid => [...records.values()].filter(record => record.workspaceUuid === uuid))
}));
vi.mock('../WaveformPeaks', () => ({ remove: vi.fn(async () => {}) }));

const { dropRendersNotPlaying, dropUnusedRenders, usedRenders } = await import('../Renders');
const WaveformPeaks = await import('../WaveformPeaks');

const stretched = createClip({
  id: 'a',
  rowId: 'r',
  audioId: 'song.wav',
  source: { start: 1, end: 3 },
  stretch: 1.5
});
const render = clip =>
  renderId({
    audioId: clip.audioId,
    start: clip.source.start,
    end: clip.source.end,
    stretch: clip.stretch,
    pitch: clip.pitch
  });
const keep = (uuid, id, kind) =>
  records.set(`${uuid}:${id}`, { key: `${uuid}:${id}`, workspaceUuid: uuid, id, kind });
const project = clips => ({
  ...createProject(),
  clips: Object.fromEntries(clips.map(clip => [clip.id, clip]))
});

describe('usedRenders', () => {
  it('lists the render of each stretched or pitched clip, none for a clip played as it is', () => {
    const plain = createClip({
      id: 'b',
      rowId: 'r',
      audioId: 'song.wav',
      source: { start: 0, end: 1 }
    });
    const pitched = { ...plain, id: 'c', pitch: -2 };

    expect(usedRenders(project([stretched, plain, pitched]))).toEqual(
      new Set([render(stretched), render(pitched)])
    );
  });
});

describe('dropUnusedRenders', () => {
  beforeEach(() => {
    records.clear();
    vi.clearAllMocks();
  });

  it('deletes the renders no clip plays, with their peaks, and keeps the rest', async () => {
    const earlier = render({ ...stretched, stretch: 1.2 });
    keep('p', render(stretched), 'derived');
    keep('p', earlier, 'derived');
    keep('p', 'song.wav', 'audio');
    keep('p', 'clip.mp4', 'video');

    expect(await dropUnusedRenders('p', project([stretched]))).toBe(1);

    expect([...records.keys()].sort()).toEqual(
      ['p:clip.mp4', `p:${render(stretched)}`, 'p:song.wav'].sort()
    );
    expect(WaveformPeaks.remove).toHaveBeenCalledWith('p', earlier);
  });

  it('leaves the renders of other projects alone', async () => {
    keep('other', render({ ...stretched, stretch: 0.8 }), 'derived');

    expect(await dropUnusedRenders('p', project([]))).toBe(0);
    expect(records.size).toBe(1);
  });
});

describe('dropRendersNotPlaying', () => {
  beforeEach(() => {
    records.clear();
    vi.clearAllMocks();
  });

  it('keeps only the renders the open project plays now, in any project', async () => {
    const earlier = render({ ...stretched, stretch: 1.2 });
    keep('open', render(stretched), 'derived');
    keep('open', earlier, 'derived');
    keep('other', render(stretched), 'derived');
    keep('other', 'song.wav', 'audio');

    expect(await dropRendersNotPlaying('open', project([stretched]))).toBe(2);

    expect([...records.keys()].sort()).toEqual([`open:${render(stretched)}`, 'other:song.wav']);
    expect(WaveformPeaks.remove).toHaveBeenCalledWith('other', render(stretched));
  });
});
