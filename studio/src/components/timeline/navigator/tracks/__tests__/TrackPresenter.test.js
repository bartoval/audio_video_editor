import { describe, it, expect, vi, beforeEach } from 'vitest';

/** The clip's audio: records how it was asked to play */
vi.mock('../../../../../lib', async importOriginal => ({
  ...(await importOriginal()),
  // 10 px a second
  getTimeFromPosX: posX => posX / 10,
  Audio: class {
    constructor(config) {
      this.config = config;
    }
    getBuffer = () => Promise.resolve({ duration: 15 });
    setGain = vi.fn();
    setPanValue = vi.fn();
    getPanValue = () => this.config.panValue;
    setVolumeData = vi.fn();
    setEq = vi.fn();
    resize = vi.fn();
    moveTo = vi.fn();
    setDuration = vi.fn();
    stretchBuffer = vi.fn().mockResolvedValue(true);
    waveformSource = () => ({ duration: 0, read: async () => new Float32Array(2) });
    releaseResources = vi.fn().mockResolvedValue(true);
  }
}));

vi.mock('../../../../../ui', async importOriginal => ({
  ...(await importOriginal()),
  createWaveform: () => ({
    el: document.createElement('div'),
    setRange: vi.fn(),
    setLoading: vi.fn(),
    refresh: vi.fn(),
    destroy: vi.fn()
  })
}));

vi.mock('../../../../../services/EventService', () => ({ emitLocal: vi.fn() }));

import TrackPresenter from '../TrackPresenter';
import { ResizeDragStrategy } from '../DragStrategy';
import { createClip, createProject, project } from '../../../../../project';
import { createEq } from '../../../../../project/eq';

/** 10-20 s of song.wav at 1.5x: 15 s on the timeline from 5 s */
const CLIP = createClip({
  id: 'clip-1',
  rowId: 'row-1',
  audioId: 'song.wav',
  label: 'Song',
  start: 5,
  source: { start: 10, end: 20 },
  stretch: 1.5,
  pitch: 2,
  gain: 0.8,
  pan: -0.5
});

describe('TrackPresenter', () => {
  let clip;

  /** The clip in the project store, drawn and played by a presenter that follows it */
  const createClipOnTimeline = (fields = {}) => {
    project.load({
      ...createProject(),
      rows: [{ id: 'row-1' }],
      clips: { [CLIP.id]: { ...CLIP, ...fields } }
    });
    const $row = document.createElement('div');
    $row.setAttribute('data-zone-group', 'row-1');
    document.body.append($row);
    const presenter = new TrackPresenter(project.getProject().clips[CLIP.id], $row);
    project.subscribe(
      current => current.clips[CLIP.id] && presenter.update(current.clips[CLIP.id])
    );

    return presenter;
  };

  beforeEach(() => {
    document.body.innerHTML = '';
    clip = createClipOnTimeline();
  });

  it('plays through its EQ, and follows a new one', () => {
    expect(clip.blob.config.eq).toBeNull();

    project.execute({ type: 'clip.setEq', clipId: CLIP.id, eq: createEq() });

    expect(clip.blob.setEq).toHaveBeenLastCalledWith(createEq());
  });

  it('plays the region of the library audio at the clip stretch, pitch, volume and pan', () => {
    expect(clip.blob.config).toMatchObject({
      idTrack: 'song.wav',
      sourceStart: 10,
      sourceEnd: 20,
      stretchFactor: 1.5,
      pitch: 2,
      startTime: 5,
      panValue: -0.5
    });
    expect(clip.blob.setGain).toHaveBeenLastCalledWith(0.8);
    expect(clip.getDuration()).toBe(15);
  });

  it('shows the clip name from the start, and follows a rename', () => {
    const $label = () => document.querySelector('.track-label');
    expect($label().textContent.trim()).toBe('Song');
    expect($label().dataset.tooltip).toBe('Song');

    project.execute({ type: 'clip.rename', clipId: CLIP.id, label: 'Chorus' });
    expect($label().textContent.trim()).toBe('Chorus');
  });

  it('starts silent when the clip is muted', () => {
    clip = createClipOnTimeline({ muted: true });

    expect(clip.blob.setGain).toHaveBeenLastCalledWith(0);
    expect(clip.isMuted()).toBe(true);
  });

  it('follows the project: length from the new stretch, audio rendered again', () => {
    project.execute({ type: 'clip.setStretch', clipId: CLIP.id, stretch: 1.2 });

    expect(clip.getDuration()).toBeCloseTo(12);
    expect(clip.getSpeed()).toBe(1.2);
    expect(clip.blob.stretchBuffer).toHaveBeenCalledWith(1.2, 2);
  });

  it('keeps a muted clip silent when its volume changes, and plays it on unmute', () => {
    project.execute({ type: 'clip.setMuted', clipId: CLIP.id, muted: true });
    project.execute({ type: 'clip.setGain', clipId: CLIP.id, gain: 0.5 });

    expect(clip.blob.setGain).toHaveBeenLastCalledWith(0);

    project.execute({ type: 'clip.setMuted', clipId: CLIP.id, muted: false });
    expect(clip.blob.setGain).toHaveBeenLastCalledWith(0.5);
  });

  it('shows and plays a preview over the project, kept through project changes, until reverted', () => {
    clip.preview({ gain: 0.3, pitch: 5 });

    expect(clip.blob.setGain).toHaveBeenLastCalledWith(0.3);
    expect(clip.blob.stretchBuffer).toHaveBeenLastCalledWith(1.5, 5);
    expect(project.getProject().clips[CLIP.id]).toMatchObject({ gain: 0.8, pitch: 2 });

    // The project changes under the preview: the preview stays on top
    project.execute({ type: 'clip.setPan', clipId: CLIP.id, pan: 0.5 });
    expect(clip.blob.setGain).toHaveBeenLastCalledWith(0.3);

    clip.revert();
    expect(clip.blob.setGain).toHaveBeenLastCalledWith(0.8);
    expect(clip.blob.stretchBuffer).toHaveBeenLastCalledWith(1.5, 2);
  });

  it('commits the stretch of an edge drag and the new start of the left edge in one step', () => {
    clip.setStart(3);
    clip.commitStretch(1.7);

    expect(project.getProject().clips[CLIP.id]).toMatchObject({ stretch: 1.7, start: 3 });
    project.undo();
    expect(project.getProject().clips[CLIP.id]).toMatchObject({ stretch: 1.5, start: 5 });
    expect(clip.getStart()).toBe(5);
  });

  it('goes back to the project when a dragged change is refused', () => {
    clip.setStart(40);

    clip.commitStretch(9);

    expect(clip.getStart()).toBe(5);
    expect(project.getProject().clips[CLIP.id].stretch).toBe(1.5);
  });
});

describe('stretching a clip by its edge', () => {
  const createPresenter = ({ start = 0, duration = 15, sourceDuration = 10 } = {}) => {
    const presenter = {
      start,
      duration,
      getStart: () => presenter.start,
      getEnd: () => presenter.start + presenter.duration,
      getDuration: () => presenter.duration,
      setStart: vi.fn(value => (presenter.start = value)),
      setDuration: vi.fn(value => (presenter.duration = value)),
      getSourceDuration: () => sourceDuration,
      commitStretch: vi.fn()
    };

    return presenter;
  };
  /** Pixels at a time on the timeline (10 px a second) */
  const posXAt = time => time * 10;

  it('stretches a clip already stretched to the length dragged over its region', () => {
    // 10 s of audio at 1.5x: dragging its right edge to 20 s makes it 20 s long, 2x
    const presenter = createPresenter();
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDrag(posXAt(20));
    strategy.onDragEnd();

    expect(presenter.setDuration).toHaveBeenLastCalledWith(20);
    expect(presenter.commitStretch).toHaveBeenCalledWith(2);
  });

  it('keeps the end in place when the left edge is dragged', () => {
    const presenter = createPresenter({ start: 0, duration: 10 });
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDrag(posXAt(2));
    strategy.onDragEnd();

    expect(presenter.start + presenter.duration).toBeCloseTo(10);
    expect(presenter.commitStretch).toHaveBeenCalledWith(0.8);
  });

  it('stops at the longest stretch', () => {
    const presenter = createPresenter();
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDrag(posXAt(40));
    strategy.onDragEnd();

    expect(presenter.setDuration).toHaveBeenLastCalledWith(20);
    expect(presenter.commitStretch).toHaveBeenCalledWith(2);
  });

  it('stretches nothing on a click on the handle', () => {
    const presenter = createPresenter();

    new ResizeDragStrategy(presenter).onDragEnd();

    expect(presenter.commitStretch).not.toHaveBeenCalled();
  });
});
