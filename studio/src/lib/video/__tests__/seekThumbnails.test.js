import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createThumbSeeker } from '../seekThumbnails';

describe('createThumbSeeker', () => {
  let video;

  beforeEach(() => {
    const createElement = document.createElement.bind(document);
    vi.spyOn(document, 'createElement').mockImplementation(tag => {
      const element = createElement(tag);
      if (tag === 'video') video = element;
      return element;
    });
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:video');
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  });

  afterEach(() => vi.restoreAllMocks());

  it('gives nothing when the browser cannot play the file, and lets it go', async () => {
    const seeker = createThumbSeeker(new Blob(['video']), { height: 80, onThumb: vi.fn() });
    video.dispatchEvent(new Event('error'));

    expect(await seeker).toBeNull();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:video');
  });

  it('makes thumbnails as wide as the video is, at the strip height', async () => {
    const seeker = createThumbSeeker(new Blob(['video']), { height: 80, onThumb: vi.fn() });
    Object.defineProperties(video, {
      videoWidth: { value: 1920 },
      videoHeight: { value: 1080 }
    });
    video.dispatchEvent(new Event('loadeddata'));
    const ready = await seeker;

    expect(ready.width).toBe(142);

    ready.destroy();
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:video');
  });
});
