import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The clock's length, as PlaybackController sets it
const clock = vi.hoisted(() => ({ duration: 0 }));

vi.mock('../../services/PlaybackController', () => ({
  default: {
    init: vi.fn(sec => (clock.duration = sec)),
    setDuration: vi.fn(sec => (clock.duration = sec)),
    registerVideo: vi.fn(),
    registerNavigator: vi.fn(),
    startLoop: vi.fn(),
    cleanup: vi.fn(),
    play: vi.fn(),
    pause: vi.fn(),
    resetPlayback: vi.fn(),
    rewind: vi.fn(),
    skipBack: vi.fn(),
    skipForward: vi.fn(),
    fastForward: vi.fn(),
    setTimeSlice: vi.fn(),
    moveFromNavigator: vi.fn(),
    moveFromPlayer: vi.fn()
  }
}));

vi.mock('../../lib', () => ({
  MasterClock: {
    getDuration: () => clock.duration,
    subscribe: vi.fn(() => () => {})
  }
}));

describe('Mediator video events', () => {
  let Mediator;
  let project;
  let storeConnectors;

  beforeEach(async () => {
    vi.resetModules();
    clock.duration = 0;
    document.body.innerHTML = `
      <div class="studio">
        <div class="studio-header"></div>
        <div class="studio-workspace"></div>
        <div class="studio-library"></div>
        <div class="studio-preview"></div>
        <div class="studio-timeline"></div>
      </div>
    `;
    const projectModule = await import('../../project');
    project = projectModule.project;
    project.load(projectModule.createProject());
    storeConnectors = await import('../../store/storeConnectors');
    storeConnectors.initStoreConnectors();
    Mediator = (await import('../Mediator.js')).default;
  });

  afterEach(() => {
    storeConnectors?.destroyStoreConnectors();
  });

  it('adds has-video and updates workspace store on load', async () => {
    const video = {
      load: vi.fn().mockResolvedValue({
        duration: 10,
        displayAspectRatio: '16:9',
        tracks: [],
        url: '/video.mp4'
      }),
      getData: vi.fn().mockReturnValue({}),
      hasVideo: () => true
    };
    Mediator.registerVideo(video);
    Mediator.registerPlayer({ init: vi.fn() });
    Mediator.registerNavigator({
      init: vi.fn().mockResolvedValue(true),
      getData: vi.fn().mockReturnValue({}),
      tracks: { getMaxEndTime: vi.fn().mockReturnValue(0) }
    });

    await Mediator.onLoadVideo();

    expect(document.querySelector('.studio')?.classList.contains('has-video')).toBe(true);
    // Only the facts about the video: its blob URL lives for this session only
    expect(project.getProject().video).toEqual({ duration: 10, displayAspectRatio: '16:9' });
  });

  it('removes has-video and clears workspace store on delete', async () => {
    const navigator = { setThumbsLoading: vi.fn(), updateDuration: vi.fn() };
    // A project whose last clip ends at 240 s
    const { createProject, createClip } = await import('../../project');
    project.load({
      ...createProject(),
      rows: [{ id: 'r' }],
      clips: {
        a: createClip({
          id: 'a',
          rowId: 'r',
          audioId: 'song.wav',
          start: 40,
          source: { start: 0, end: 200 }
        })
      }
    });
    project.execute(
      { type: 'project.setVideo', video: { duration: 5, displayAspectRatio: '16:9' } },
      { record: false }
    );
    clock.duration = 5;
    Mediator.registerNavigator(navigator);

    Mediator.onVideoDeleted();

    expect(document.querySelector('.studio')?.classList.contains('has-video')).toBe(false);
    expect(project.getProject().video).toBeNull();
    // Deleting the file is not a change undo could take back
    expect(project.canUndo()).toBe(false);
    // Without the video the timeline ends where its clips end
    expect(clock.duration).toBe(240);
    expect(navigator.updateDuration).toHaveBeenCalledWith(240);
    expect(navigator.setThumbsLoading).toHaveBeenCalledWith(true);
  });

  it('initializes the saved timeline when the video is missing locally', async () => {
    const saved = {
      hasVideo: true,
      tracks: [{ id: 'track-1', startTime: 2, durationTime: 5 }],
      markers: [{ time: 3 }]
    };
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    Mediator.registerVideo({
      load: vi.fn().mockResolvedValue({ url: null, duration: 10, displayAspectRatio: '16:9' }),
      hasVideo: () => false
    });
    Mediator.registerPlayer({ init: vi.fn() });
    Mediator.registerNavigator(navigator);

    await expect(Mediator.onLoadVideo(saved)).resolves.toEqual({ success: true });

    expect(navigator.init).toHaveBeenCalledWith(10);
    expect(project.getProject().video?.duration).toBe(10);
    expect(document.querySelector('.studio').classList.contains('has-video')).toBe(true);
  });

  it('opens a saved project with a video through the video path', async () => {
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    const load = vi.fn().mockResolvedValue({ url: null, duration: 10, displayAspectRatio: '16:9' });
    Mediator.registerVideo({ load, hasVideo: () => false });
    Mediator.registerPlayer({ init: vi.fn() });
    Mediator.registerNavigator(navigator);

    await Mediator.open({ hasVideo: true });

    expect(load).toHaveBeenCalled();
    expect(navigator.init).toHaveBeenCalledWith(10);
  });

  it('opens a saved project without a video audio-only', async () => {
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    const initAudioOnly = vi.fn();
    Mediator.registerPlayer({ initAudioOnly });
    Mediator.registerNavigator(navigator);

    await expect(Mediator.open({})).resolves.toEqual({ success: true });

    expect(initAudioOnly).toHaveBeenCalled();
    expect(navigator.init).toHaveBeenCalled();
  });

  it('attaches an imported video to the open project, keeping its unsaved changes and history', async () => {
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    Mediator.registerVideo({
      load: vi.fn().mockResolvedValue({ url: 'blob:x', duration: 8, displayAspectRatio: '4:3' }),
      hasVideo: () => true
    });
    Mediator.registerPlayer({ init: vi.fn() });
    Mediator.registerNavigator(navigator);
    project.execute({ type: 'marker.add', marker: { time: 2 } });

    await expect(Mediator.attachVideo()).resolves.toEqual({ success: true });

    expect(project.getProject().markers).toHaveLength(1);
    expect(project.isDirty()).toBe(true);
    expect(project.canUndo()).toBe(true);
    expect(project.getProject().video).toEqual({ duration: 8, displayAspectRatio: '4:3' });
    expect(navigator.init).toHaveBeenCalledWith(8);
  });

  it('drops a previous video when the project opens audio-only', async () => {
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    Mediator.registerPlayer({ initAudioOnly: vi.fn() });
    Mediator.registerNavigator(navigator);
    project.execute(
      { type: 'project.setVideo', video: { duration: 5, displayAspectRatio: '16:9' } },
      { record: false }
    );

    await expect(Mediator.initAudioOnly({ maxAudioEnd: 30 })).resolves.toEqual({ success: true });

    expect(project.getProject().video).toBeNull();
    expect(document.querySelector('.studio')?.classList.contains('has-video')).toBe(false);
  });

  it('keeps an audio-only timeline as long as its clips, and a video one as its video', async () => {
    const { createClip } = await import('../../project');
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    Mediator.registerPlayer({ initAudioOnly: vi.fn() });
    Mediator.registerNavigator(navigator);
    await Mediator.initAudioOnly({});
    const opened = clock.duration;
    const clip = (id, start) =>
      createClip({ id, rowId: 'r', audioId: 'song.wav', start, source: { start: 0, end: 900 } });

    project.execute({ type: 'row.add', id: 'r' });
    project.execute({ type: 'clip.add', clip: clip('a', 0) });

    expect(clock.duration).toBeGreaterThan(opened);
    expect(navigator.updateDuration).toHaveBeenLastCalledWith(clock.duration);

    navigator.updateDuration.mockClear();
    project.execute(
      { type: 'project.setVideo', video: { duration: 5, displayAspectRatio: '16:9' } },
      { record: false }
    );
    project.execute({ type: 'clip.add', clip: clip('b', 900) });

    expect(navigator.updateDuration).not.toHaveBeenCalled();
  });

  it('lets an edit lengthen the audio-only timeline but not shorten it, so the view never rescales; Fit ends it after the last clip again', async () => {
    const { createClip } = await import('../../project');
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    Mediator.registerPlayer({ initAudioOnly: vi.fn() });
    Mediator.registerNavigator(navigator);
    await Mediator.initAudioOnly({});
    project.execute({ type: 'row.add', id: 'r' });
    project.execute({
      type: 'clip.add',
      clip: createClip({ id: 'a', rowId: 'r', audioId: 'song.wav', source: { start: 0, end: 30 } })
    });
    expect(clock.duration).toBe(30);
    navigator.updateDuration.mockClear();

    // Shorter: the timeline keeps its length
    project.execute({ type: 'clip.setStretch', clipId: 'a', stretch: 0.5 });
    expect(clock.duration).toBe(30);
    expect(navigator.updateDuration).not.toHaveBeenCalled();

    // Longer: it grows
    project.execute({ type: 'clip.setStretch', clipId: 'a', stretch: 1.5 });
    expect(clock.duration).toBe(45);
    expect(navigator.updateDuration).toHaveBeenLastCalledWith(45);

    project.execute({ type: 'clip.setStretch', clipId: 'a', stretch: 0.5 });
    Mediator.fitTimelineToClips();
    expect(clock.duration).toBe(15);
    expect(navigator.updateDuration).toHaveBeenLastCalledWith(15);
  });

  it("replaces an empty project's placeholder length with its first clips", async () => {
    const { createClip } = await import('../../project');
    const navigator = { init: vi.fn().mockResolvedValue(true), updateDuration: vi.fn() };
    Mediator.registerPlayer({ initAudioOnly: vi.fn() });
    Mediator.registerNavigator(navigator);
    await Mediator.initAudioOnly({});
    const placeholder = clock.duration;

    project.execute({ type: 'row.add', id: 'r' });
    project.execute({
      type: 'clip.add',
      clip: createClip({ id: 'a', rowId: 'r', audioId: 'song.wav', source: { start: 0, end: 12 } })
    });

    expect(placeholder).toBeGreaterThan(12);
    expect(clock.duration).toBe(12);
  });
});
