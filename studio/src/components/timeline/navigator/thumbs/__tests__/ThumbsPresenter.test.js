import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const views = vi.hoisted(() => []);

vi.mock('../ThumbsView', () => ({
  THUMB_HEIGHT: 80,
  default: class {
    constructor(_parent, options) {
      this.options = options;
      for (const method of [
        'setDuration',
        'setThumbWidth',
        'setVideo',
        'setThumbs',
        'addThumb',
        'clear',
        'moveTo',
        'destroy'
      ]) {
        this[method] = vi.fn();
      }
      views.push(this);
    }
  }
}));
vi.mock('../../../../../services/workspace', () => ({ getUuid: () => 'ws' }));
vi.mock('../../../../../services/local/IndexedDB', () => ({
  default: { getWorkspace: vi.fn(async () => ({ videoInfo: { localMediaId: 'clip.mp4' } })) }
}));
vi.mock('../../../../../services/local/LocalMedia', () => ({
  get: vi.fn(async () => ({ blob: video }))
}));
vi.mock('../../../../../services/local/VideoThumbs', () => ({
  get: vi.fn(async () => null),
  save: vi.fn(async () => {})
}));
vi.mock('../../../../../lib/video/mp4', () => ({
  // last sample at 20000 s: the grid step is 20000 / 2000 = 10 s
  readMp4Track: vi.fn(async () => ({ samples: [{ time: 0 }, { time: 20000 }] }))
}));
vi.mock('../../../../../lib/video/decodeThumbnails', () => ({
  canDecode: vi.fn(async () => true),
  thumbSize: () => ({ width: 100, height: 80 }),
  decodeThumbnails: vi.fn()
}));
vi.mock('../../../../../lib/video/seekThumbnails', () => ({ createThumbSeeker: vi.fn() }));

const video = new Blob(['video']);

import ThumbsPresenter from '../ThumbsPresenter';
import IndexedDB from '../../../../../services/local/IndexedDB';
import * as VideoThumbs from '../../../../../services/local/VideoThumbs';
import { canDecode, decodeThumbnails } from '../../../../../lib/video/decodeThumbnails';
import { createThumbSeeker } from '../../../../../lib/video/seekThumbnails';
import { createProject, project } from '../../../../../project';

const image = name => new Blob([name], { type: 'image/webp' });

describe('ThumbsPresenter', () => {
  let presenter;
  let view;

  beforeEach(() => {
    vi.clearAllMocks();
    views.length = 0;
    project.load(createProject());
    presenter = new ThumbsPresenter(document.createElement('div'));
    [view] = views;
  });

  afterEach(() => presenter.destroy());

  it('shows the stored strip without decoding', async () => {
    const images = [image('0'), image('10')];
    VideoThumbs.get.mockResolvedValueOnce({ interval: 10, width: 120, height: 80, images });

    await presenter.init(30);

    expect(view.setDuration).toHaveBeenCalledWith(30);
    expect(view.setVideo).toHaveBeenCalledWith(video);
    expect(view.setThumbWidth).toHaveBeenCalledWith(120);
    expect(view.setThumbs).toHaveBeenCalledWith([
      { time: 0, image: images[0] },
      { time: 10, image: images[1] }
    ]);
    expect(decodeThumbnails).not.toHaveBeenCalled();
  });

  it('shows keyframes first, then the grid, and stores it', async () => {
    const keyframe = image('key');
    const grid = [image('0'), image('10')];
    let finish;
    decodeThumbnails.mockImplementationOnce((_blob, _track, { onPreview }) => {
      onPreview(12, keyframe);
      return new Promise(resolve => (finish = resolve));
    });

    await presenter.init(30);
    expect(view.addThumb).toHaveBeenCalledWith(12, keyframe);

    finish(grid);
    await vi.waitFor(() =>
      expect(VideoThumbs.save).toHaveBeenCalledWith('ws', 'clip.mp4', {
        interval: 10,
        width: 100,
        height: 80,
        images: grid
      })
    );
    expect(view.setThumbs).toHaveBeenLastCalledWith([
      { time: 0, image: grid[0] },
      { time: 10, image: grid[1] }
    ]);
  });

  it('stops decoding when the video goes away', async () => {
    let signal;
    let finish;
    decodeThumbnails.mockImplementationOnce((_blob, _track, options) => {
      signal = options.signal;
      return new Promise(resolve => (finish = resolve));
    });

    await presenter.init(30);
    view.clear.mockClear();
    presenter.setLoading(true);
    finish([image('0')]);
    await Promise.resolve();

    expect(signal.aborted).toBe(true);
    expect(view.clear).toHaveBeenCalled();
    expect(VideoThumbs.save).not.toHaveBeenCalled();
  });

  it('seeks the video for the tiles the view misses when WebCodecs cannot read it', async () => {
    const seeker = { width: 90, request: vi.fn(), destroy: vi.fn() };
    canDecode.mockResolvedValueOnce(false);
    createThumbSeeker.mockResolvedValueOnce(seeker);

    await presenter.init(30);
    view.options.onMissing([10, 20]);

    expect(view.setThumbWidth).toHaveBeenCalledWith(90);
    expect(seeker.request).toHaveBeenCalledWith([10, 20]);

    // The seeker's thumbnails go to the view
    createThumbSeeker.mock.calls[0][1].onThumb(10, image('10'));
    expect(view.addThumb).toHaveBeenCalledWith(10, expect.any(Blob));

    presenter.setLoading(true);
    expect(seeker.destroy).toHaveBeenCalled();
  });

  it('leaves the strip empty for a project without video', async () => {
    IndexedDB.getWorkspace.mockResolvedValueOnce({ videoInfo: null });

    await presenter.init(30);

    expect(view.setVideo).not.toHaveBeenCalled();
    expect(view.setThumbs).not.toHaveBeenCalled();
  });

  it('starts the tiles at the scene markers of the project', () => {
    const { cuts } = view.options;
    expect(cuts.get()).toEqual([]);

    project.execute({ type: 'marker.setScenes', scenes: [{ time: 2 }, { time: 4 }] });

    expect(cuts.get()).toEqual([2, 4]);
  });
});
