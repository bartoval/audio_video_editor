import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// 10 px per second: a 100 px slot spans 10 s
vi.mock('../../../../../lib', async importOriginal => ({
  ...(await importOriginal()),
  getPosXFromTime: time => time * 10,
  getTimeFromPosX: posX => posX / 10
}));

import ThumbsView from '../ThumbsView';
import { signal } from '../../../../../lib/signal';

const image = name => new Blob([name], { type: 'image/webp' });
const sources = parent =>
  Array.from(parent.querySelectorAll('img'), img => img.getAttribute('src'));
const frame = () => new Promise(resolve => requestAnimationFrame(resolve));
/** Thumbnails every `interval` seconds, as the presenter gives them */
const strip = (images, interval) => images.map((image, i) => ({ time: i * interval, image }));

describe('ThumbsView', () => {
  let parent;
  let view;
  let cuts;
  let onMissing;
  const urls = new Map();

  /** The strip a presenter shows: 30 s of video, thumbnails 100 px wide */
  const show = list => {
    view.setDuration(30);
    view.setThumbWidth(100);
    view.setThumbs(list);
  };

  beforeEach(() => {
    vi.clearAllMocks();
    urls.clear();
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
      const url = `blob:${urls.size}`;
      urls.set(blob, url);
      return url;
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    parent = document.createElement('div');
    Object.defineProperty(parent, 'clientWidth', { value: 300 });
    document.body.appendChild(parent);
    cuts = signal([]);
    onMissing = vi.fn();
    view = new ThumbsView(parent, { cuts, onMissing });
  });

  afterEach(() => {
    view.destroy();
    parent.remove();
    vi.restoreAllMocks();
  });

  it('shows a tile per thumbnail width, each with its thumbnail', async () => {
    const images = [image('0'), image('10'), image('20'), image('30')];
    show(strip(images, 10));

    // slots at 0, 10 and 20 s
    await vi.waitFor(() =>
      expect(sources(parent)).toEqual(images.slice(0, 3).map(i => urls.get(i)))
    );
  });

  it('shows thumbnails as they come, then the whole strip in their place', async () => {
    const keyframe = image('key');
    const grid = [image('0'), image('10'), image('20'), image('30')];
    show([]);
    view.addThumb(12, keyframe);

    await vi.waitFor(() => expect(sources(parent)).toEqual(Array(3).fill(urls.get(keyframe))));

    view.setThumbs(strip(grid, 10));
    await vi.waitFor(() => expect(sources(parent)).toEqual(grid.slice(0, 3).map(i => urls.get(i))));
  });

  it('reports the visible tiles that have no thumbnail close to them', async () => {
    show([{ time: 0, image: image('0') }]);
    await frame();

    expect(onMissing).toHaveBeenLastCalledWith([10, 20]);
  });

  it('empties when cleared', async () => {
    show(strip([image('0'), image('10')], 10));
    await vi.waitFor(() => expect(parent.querySelectorAll('img').length).toBeGreaterThan(0));

    view.clear();

    expect(parent.querySelectorAll('img')).toHaveLength(0);
  });

  describe('with scene cuts', () => {
    // A thumbnail every 5 s: 0, 5, ... 30
    const images = Array.from({ length: 7 }, (_, i) => image(String(i * 5)));
    const tiles = () =>
      Array.from(parent.querySelectorAll('li'), li => ({
        left: li.style.left,
        width: li.style.width,
        src: li.querySelector('img').getAttribute('src')
      }));
    const at = seconds => urls.get(images[seconds / 5]);

    beforeEach(() => show(strip(images, 5)));

    it('starts a tile at each cut and cuts the tile before it short', async () => {
      cuts.set([15]);
      await vi.waitFor(() =>
        expect(tiles()).toEqual([
          { left: '0px', width: '100px', src: at(0) },
          { left: '100px', width: '50px', src: at(10) },
          { left: '150px', width: '100px', src: at(15) },
          { left: '250px', width: '50px', src: at(25) }
        ])
      );
    });

    it("shows a scene's own first frame, not a closer one from the scene before", async () => {
      // 15 s is closer to 17 s than 20 s, but it is before the cut
      cuts.set([17]);

      await vi.waitFor(() =>
        expect(tiles().find(tile => tile.left === '170px')).toEqual({
          left: '170px',
          width: '100px',
          src: at(20)
        })
      );
    });

    it('gives no tile to a scene too narrow to see at this zoom', async () => {
      // 0.5 s is 5 px from the start: the first tile keeps it
      cuts.set([0.5, 20]);

      await vi.waitFor(() =>
        expect(tiles().map(tile => tile.left)).toEqual(['0px', '100px', '200px'])
      );
      expect(tiles()[1].width).toBe('100px');
    });
  });

  describe('hover preview', () => {
    const images = [image('0'), image('10'), image('20'), image('30')];
    const preview = () => document.querySelector('.thumb-preview');
    const shown = () => preview().querySelector('img').getAttribute('src');
    const isShown = () => preview()?.classList.contains('visible') ?? false;
    const point = clientX =>
      parent.querySelector('.thumbs').dispatchEvent(new PointerEvent('pointermove', { clientX }));

    beforeEach(() => {
      show(strip(images, 10));
      vi.useFakeTimers();
    });

    afterEach(() => vi.useRealTimers());

    it('does not appear while the pointer crosses the strip', () => {
      for (let x = 0; x < 300; x += 30) {
        point(x);
        vi.advanceTimersByTime(100);
      }

      expect(isShown()).toBe(false);
    });

    it('appears once the pointer rests, then follows it at once', () => {
      point(50);
      vi.advanceTimersByTime(249);
      expect(isShown()).toBe(false);

      vi.advanceTimersByTime(1);
      expect(isShown()).toBe(true);
      expect(shown()).toBe(urls.get(images[0]));

      // 28 s: the thumbnail at 30 s, with no wait
      point(280);
      expect(shown()).toBe(urls.get(images[3]));
    });

    it('goes away when the pointer leaves, and waits again next time', () => {
      point(50);
      vi.advanceTimersByTime(250);
      parent.querySelector('.thumbs').dispatchEvent(new PointerEvent('pointerleave'));
      expect(isShown()).toBe(false);

      point(60);
      expect(isShown()).toBe(false);
    });
  });
});
