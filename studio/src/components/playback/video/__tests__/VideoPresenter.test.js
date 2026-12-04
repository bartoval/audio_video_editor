import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

vi.mock('../../../../services/local/IndexedDB', () => ({
  default: {
    saveWorkspace: vi.fn().mockResolvedValue(undefined),
    getWorkspace: vi.fn().mockResolvedValue(undefined)
  }
}));

vi.mock('../../../../services/local/LocalMedia', () => ({
  get: vi.fn(),
  remove: vi.fn(),
  videoFile: vi.fn(async () => new Blob(['video']))
}));

vi.mock('../../../../lib/video/detectScenes', () => ({ detectScenes: vi.fn() }));
vi.mock('../../../../services/ErrorHandler', () => ({ default: { handle: vi.fn() } }));

vi.mock('../../../Mediator', () => ({
  default: {
    registerVideo: vi.fn(),
    onVideoDeleted: vi.fn(),
    onLoadVideo: vi.fn()
  }
}));

vi.mock('../../../core/ConfirmModal', () => ({
  default: { show: vi.fn().mockResolvedValue(true) }
}));

vi.mock('../../../../services/workspace', () => ({
  getUuid: vi.fn(() => 'test-uuid')
}));

vi.mock('../../../../lib', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    MasterClock: { registerVideo: vi.fn(), subscribe: vi.fn(() => () => {}) }
  };
});

const eventListeners = new Map();

vi.mock('../../../../services/EventService', () => ({
  on: vi.fn((event, callback) => {
    if (!eventListeners.has(event)) eventListeners.set(event, new Set());
    eventListeners.get(event).add(callback);
    return () => eventListeners.get(event)?.delete(callback);
  }),
  emitLocal: vi.fn((event, payload) => {
    eventListeners.get(event)?.forEach(cb => cb(payload));
  })
}));

vi.mock('../../../../config/ui', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    RESIZE_BOUNDS: { defaultHeightPercent: 0.4, minHeightPercent: 0.2 },
    UPLOAD: { VIDEO_EXTENSIONS: '.mp4,.webm,.mov' }
  };
});

vi.mock('../../../../config/constants', async importOriginal => {
  const actual = await importOriginal();
  return {
    ...actual,
    LABEL: { ...actual.LABEL, NO_VIDEO: 'No video', IMPORT_VIDEO: 'Import', CHANGE_VIDEO: 'Change' }
  };
});

describe('VideoPresenter', () => {
  let VideoPresenter;
  let EventService;
  let $parent;

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  beforeEach(async () => {
    vi.resetModules();
    eventListeners.clear();
    document.body.innerHTML = '<div class="studio-preview"></div>';
    $parent = document.querySelector('.studio-preview');
    VideoPresenter = (await import('../VideoPresenter.js')).default;
    EventService = await import('../../../../services/EventService');
  });

  it('tells the layout the height the video was dragged to', async () => {
    new VideoPresenter($parent);
    const $resizer = $parent.querySelector('.resizer');
    const pointer = (type, target, clientY) =>
      target.dispatchEvent(
        new PointerEvent(type, { pointerId: 1, button: 0, clientY, bubbles: true })
      );

    pointer('pointerdown', $resizer, 100);
    pointer('pointermove', window, 500);

    // From 100 px under the video's bottom edge (0 here) to 500: a 400 px video
    await vi.waitFor(() =>
      expect(EventService.emitLocal).toHaveBeenCalledWith('layout:resize', { height: 400 })
    );
    pointer('pointerup', window, 500);
  });

  it('tells the layout the size the video took', async () => {
    const IndexedDB = (await import('../../../../services/local/IndexedDB')).default;
    IndexedDB.getWorkspace.mockResolvedValue({
      videoInfo: { duration: 10000, displayAspectRatio: '16:9', localMediaId: 'missing' }
    });
    Object.defineProperty(document.body, 'offsetWidth', { value: 1600, configurable: true });
    const presenter = new VideoPresenter($parent);

    try {
      await presenter.load();

      const height = window.innerHeight * 0.4;
      expect(EventService.emitLocal).toHaveBeenCalledWith('video:resized', {
        width: (height * 16) / 9,
        height
      });
    } finally {
      presenter.destroy();
      delete document.body.offsetWidth;
    }
  });

  it('shows its actions in place of the empty state once its video loaded', async () => {
    const IndexedDB = (await import('../../../../services/local/IndexedDB')).default;
    IndexedDB.getWorkspace.mockResolvedValue({
      videoInfo: { duration: 10000, displayAspectRatio: '16:9', localMediaId: 'missing' }
    });
    const presenter = new VideoPresenter($parent);
    const emptyState = $parent.querySelector('.video-empty-state');
    expect(emptyState.classList.contains('hide')).toBe(false);

    await presenter.load();

    expect(emptyState.classList.contains('hide')).toBe(true);
    presenter.destroy();
  });

  it('shows the empty state when no video loads', async () => {
    const IndexedDB = (await import('../../../../services/local/IndexedDB')).default;
    IndexedDB.getWorkspace.mockResolvedValue(undefined);
    const presenter = new VideoPresenter($parent);

    await expect(presenter.load()).rejects.toThrow();

    expect($parent.querySelector('.video-empty-state').classList.contains('hide')).toBe(false);
    expect($parent.querySelector('.content-video').classList.contains('hide')).toBe(true);
    presenter.destroy();
  });

  it('takes the video away and shows the empty state once it is deleted', async () => {
    const IndexedDB = (await import('../../../../services/local/IndexedDB')).default;
    const Mediator = (await import('../../../Mediator')).default;
    IndexedDB.getWorkspace.mockResolvedValue({
      videoInfo: { duration: 10000, displayAspectRatio: '16:9', localMediaId: 'missing' }
    });
    const presenter = new VideoPresenter($parent);
    await presenter.load();

    $parent.querySelector('.video-menu-btn').click();
    [...document.querySelectorAll('.menu')]
      .at(-1)
      .querySelector('[role="menuitem"][data-id="delete"]')
      .click();

    await vi.waitFor(() => expect(Mediator.onVideoDeleted).toHaveBeenCalled());
    expect($parent.querySelector('.video-empty-state').classList.contains('hide')).toBe(false);
    expect($parent.querySelector('.content-video').classList.contains('hide')).toBe(true);
    presenter.destroy();
  });

  it('shows that the video file is missing and opens without a server request', async () => {
    const IndexedDB = (await import('../../../../services/local/IndexedDB')).default;
    const LocalMedia = await import('../../../../services/local/LocalMedia');
    const { MasterClock } = await import('../../../../lib');
    IndexedDB.getWorkspace.mockResolvedValue({
      videoInfo: { duration: 10000, displayAspectRatio: '16:9', localMediaId: 'missing' }
    });
    LocalMedia.get.mockResolvedValue(undefined);
    vi.stubGlobal('fetch', vi.fn());
    const presenter = new VideoPresenter($parent);

    try {
      expect(await presenter.load()).toMatchObject({ url: null, duration: 10 });
      expect(presenter.hasVideo()).toBe(false);
      expect($parent.textContent).toContain('Import it again');
      expect($parent.querySelector('.content-video').classList.contains('hide')).toBe(false);
      expect($parent.querySelector('source').hasAttribute('src')).toBe(false);
      expect(MasterClock.registerVideo).toHaveBeenLastCalledWith(null);
      expect(fetch).not.toHaveBeenCalled();

      LocalMedia.get.mockResolvedValue({ blob: new Blob(['downloaded video']) });
      vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:downloaded-video');
      vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
      expect(await presenter.load()).toMatchObject({ url: 'blob:downloaded-video', duration: 10 });
      expect(presenter.hasVideo()).toBe(true);
      expect($parent.querySelector('source').getAttribute('src')).toBe('blob:downloaded-video');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      presenter.destroy();
    }
  });

  it('asks to import again a video that was never on this device', async () => {
    const IndexedDB = (await import('../../../../services/local/IndexedDB')).default;
    // What the v9 upgrade leaves of a project whose video stayed on the server
    IndexedDB.getWorkspace.mockResolvedValue({
      videoInfo: {},
      tracks: [{ startTime: 600, durationTime: 100 }]
    });
    vi.stubGlobal('fetch', vi.fn());
    const presenter = new VideoPresenter($parent);
    try {
      expect(await presenter.load()).toMatchObject({ url: null, duration: 700 });
      expect($parent.textContent).toContain('Import it again');
      expect(fetch).not.toHaveBeenCalled();
    } finally {
      presenter.destroy();
    }
  });

  describe('scene detection', () => {
    const openMenu = () => $parent.querySelector('.video-menu-btn').click();
    // The last menu opened: a closed one leaves the page after its animation
    const menuItem = id =>
      [...document.querySelectorAll('.menu')]
        .at(-1)
        ?.querySelector(`[role="menuitem"][data-id="${id}"]`) ?? null;
    const strip = () => $parent.querySelector('.video-scene-progress');

    it('finds the cuts on this device, shows progress on the video, then hands them to the markers', async () => {
      const { detectScenes } = await import('../../../../lib/video/detectScenes');
      const scenes = [{ time: 2, type: 'cut' }];
      let progressShown;
      detectScenes.mockImplementation(async (_video, { onProgress }) => {
        onProgress(0.5);
        progressShown = [strip().hidden, strip().textContent.includes('50%')];
        return scenes;
      });
      new VideoPresenter($parent);

      openMenu();
      menuItem('sceneDetect').click();
      await vi.waitFor(() =>
        expect(EventService.emitLocal).toHaveBeenCalledWith('sceneDetection:ready', { scenes })
      );

      expect(detectScenes).toHaveBeenCalledWith(expect.any(Blob), expect.anything());
      expect(progressShown).toEqual([false, true]);
      await vi.waitFor(() => expect(strip().hidden).toBe(true));
    });

    it('offers to stop while it runs, and stopping reports no error', async () => {
      const { detectScenes } = await import('../../../../lib/video/detectScenes');
      const { default: ErrorHandler } = await import('../../../../services/ErrorHandler');
      let signal;
      detectScenes.mockImplementation(
        (_video, options) =>
          new Promise((_resolve, reject) => {
            signal = options.signal;
            signal.addEventListener('abort', () => reject(signal.reason));
          })
      );
      new VideoPresenter($parent);

      openMenu();
      menuItem('sceneDetect').click();
      await vi.waitFor(() => expect(signal).toBeDefined());
      openMenu();
      expect(menuItem('sceneDetect')).toBeNull();
      menuItem('sceneCancel').click();

      await vi.waitFor(() => expect(strip().hidden).toBe(true));
      expect(signal.aborted).toBe(true);
      expect(detectScenes).toHaveBeenCalledTimes(1);
      expect(ErrorHandler.handle).not.toHaveBeenCalled();
    });

    it('stops from the X on the video', async () => {
      const { detectScenes } = await import('../../../../lib/video/detectScenes');
      let signal;
      detectScenes.mockImplementation(
        (_video, options) =>
          new Promise((_resolve, reject) => {
            signal = options.signal;
            signal.addEventListener('abort', () => reject(signal.reason));
          })
      );
      new VideoPresenter($parent);

      openMenu();
      menuItem('sceneDetect').click();
      await vi.waitFor(() => expect(strip().hidden).toBe(false));
      strip().querySelector('button').click();

      await vi.waitFor(() => expect(strip().hidden).toBe(true));
      expect(signal.aborted).toBe(true);
    });

    it('reports a video it cannot read and clears the progress', async () => {
      const { detectScenes } = await import('../../../../lib/video/detectScenes');
      const { default: ErrorHandler } = await import('../../../../services/ErrorHandler');
      detectScenes.mockRejectedValue(new Error('This browser cannot decode the video.'));
      new VideoPresenter($parent);

      openMenu();
      menuItem('sceneDetect').click();
      await vi.waitFor(() => expect(ErrorHandler.handle).toHaveBeenCalled());

      expect(ErrorHandler.handle.mock.calls[0][0].message).toBe(
        'This browser cannot decode the video.'
      );
      expect(strip().hidden).toBe(true);
    });
  });
});
