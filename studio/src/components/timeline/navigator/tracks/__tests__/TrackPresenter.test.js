import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../../lib', async importOriginal => ({
  ...(await importOriginal()),
  // 10 px a second
  getTimeFromPosX: posX => posX / 10
}));

/** The audio engine: records what the clip asks of it, and reports a status set by the test */
vi.mock('../../../../../services/audioEngine', () => {
  let status = { clips: {} };
  const listeners = new Set();

  return {
    default: {
      setPreview: vi.fn(),
      listen: vi.fn(),
      tap: vi.fn(() => ({ read: () => [-30] })),
      source: vi.fn(clipId => ({
        waveform: { duration: 0, read: async () => new Float32Array(2) },
        status: () => status.clips[clipId] ?? null
      })),
      status: {
        get: () => status,
        subscribe: listener => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        }
      },
      /** Test helper: the engine reports a clip's audio */
      report(clipId, clipStatus) {
        status = { clips: { ...status.clips, [clipId]: clipStatus } };
        listeners.forEach(listener => listener(status));
      }
    }
  };
});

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
import audioEngine from '../../../../../services/audioEngine';
import * as EventService from '../../../../../services/EventService';
import { clipMix } from '../../../../../project/mix';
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
    vi.clearAllMocks();
    document.body.innerHTML = '';
    clip = createClipOnTimeline();
  });

  it('draws the audio the engine plays for it', () => {
    expect(audioEngine.source).toHaveBeenCalledWith(CLIP.id);
    expect(clip.getDuration()).toBe(15);
  });

  it('shows the clip name from the start, and follows a rename', () => {
    const $label = () => document.querySelector('.track-label');
    expect($label().textContent.trim()).toBe('Song');
    expect($label().dataset.tooltip).toBe('Song');

    project.execute({ type: 'clip.rename', clipId: CLIP.id, label: 'Chorus' });
    expect($label().textContent.trim()).toBe('Chorus');
  });

  it('leaves changes of the project to the mix: no preview for them', () => {
    project.execute({ type: 'clip.setStretch', clipId: CLIP.id, stretch: 1.2 });
    project.execute({ type: 'clip.setEq', clipId: CLIP.id, eq: createEq() });

    expect(clip.getDuration()).toBeCloseTo(12);
    expect(audioEngine.setPreview).not.toHaveBeenCalled();
  });

  it('shows a muted clip as muted', () => {
    project.execute({ type: 'clip.setMuted', clipId: CLIP.id, muted: true });

    expect(clip.isMuted()).toBe(true);
  });

  it('has a preview heard over the project, kept through project changes, until reverted', () => {
    clip.preview({ gain: 0.3, pitch: 5 });

    const heard = () => audioEngine.setPreview.mock.lastCall[1];
    expect(audioEngine.setPreview).toHaveBeenLastCalledWith(CLIP.id, expect.anything());
    expect(heard().clip.gain).toBe(0.3);
    expect(heard().source).toMatchObject({ audioId: 'song.wav', stretch: 1.5, pitch: 5 });
    expect(project.getProject().clips[CLIP.id]).toMatchObject({ gain: 0.8, pitch: 2 });

    // The project changes under the preview: the preview stays on top
    project.execute({ type: 'clip.setPan', clipId: CLIP.id, pan: 0.5 });
    expect(heard().clip).toMatchObject({ gain: 0.3, pan: 0.5 });

    clip.revert();
    expect(audioEngine.setPreview).toHaveBeenLastCalledWith(CLIP.id, null);
  });

  it('hears an EQ being dragged until the draft or the project gives it another', () => {
    const eq = createEq();
    clip.hearEq(eq);

    expect(audioEngine.setPreview).toHaveBeenLastCalledWith(
      CLIP.id,
      clipMix({ ...project.getProject().clips[CLIP.id], eq })
    );

    project.execute({ type: 'clip.setEq', clipId: CLIP.id, eq });
    expect(audioEngine.setPreview).toHaveBeenLastCalledWith(CLIP.id, null);
  });

  it('shows a skeleton while new audio is rendered, then draws it and tells the Inspector', () => {
    audioEngine.report(CLIP.id, { state: 'loading', version: 0 });
    audioEngine.report(CLIP.id, { state: 'ready', version: 1 });
    expect(clip.waveform.setLoading).not.toHaveBeenCalledWith(true);
    // The first audio is drawn again once found: a read before it got silence
    expect(clip.waveform.refresh).toHaveBeenCalledTimes(1);
    expect(EventService.emitLocal).not.toHaveBeenCalledWith(expect.anything(), { clip });

    audioEngine.report(CLIP.id, { state: 'loading', version: 1 });
    expect(clip.waveform.setLoading).toHaveBeenLastCalledWith(true);

    audioEngine.report(CLIP.id, { state: 'ready', version: 2 });
    expect(clip.waveform.refresh).toHaveBeenCalledTimes(2);
    expect(clip.waveform.setLoading).toHaveBeenLastCalledWith(false);
    expect(EventService.emitLocal).toHaveBeenCalledWith(expect.anything(), { clip });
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

    strategy.onDragStart(posXAt(15));
    strategy.onDrag(posXAt(20));
    strategy.onDragEnd();

    expect(presenter.setDuration).toHaveBeenLastCalledWith(20);
    expect(presenter.commitStretch).toHaveBeenCalledWith(2);
  });

  it('keeps the end in place when the left edge is dragged', () => {
    const presenter = createPresenter({ start: 0, duration: 10 });
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDragStart(posXAt(0));
    strategy.onDrag(posXAt(2));
    strategy.onDragEnd();

    expect(presenter.start + presenter.duration).toBeCloseTo(10);
    expect(presenter.commitStretch).toHaveBeenCalledWith(0.8);
  });

  it('stops at the longest stretch', () => {
    const presenter = createPresenter();
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDragStart(posXAt(15));
    strategy.onDrag(posXAt(40));
    strategy.onDragEnd();

    expect(presenter.setDuration).toHaveBeenLastCalledWith(20);
    expect(presenter.commitStretch).toHaveBeenCalledWith(2);
  });

  it('follows the pointer while dragged, and settles on the nearest stretch it keeps when let go', () => {
    // 10 s of audio: its right edge dragged to 12.34 s
    const presenter = createPresenter({ duration: 10 });
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDragStart(posXAt(10));
    strategy.onDrag(posXAt(12.34));
    expect(presenter.setDuration).toHaveBeenLastCalledWith(expect.closeTo(12.34, 6));

    strategy.onDragEnd();
    expect(presenter.commitStretch).toHaveBeenCalledWith(1.23);
    expect(presenter.duration).toBeCloseTo(12.3, 6);
  });

  it('moves the edge by as much as the pointer moves, wherever on the handle it was grabbed', () => {
    // Grabbed half a second inside the right edge of a 10 s clip, then moved 2 s right
    const presenter = createPresenter({ duration: 10 });
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDragStart(posXAt(9.5));
    strategy.onDrag(posXAt(9.5));
    expect(presenter.duration).toBeCloseTo(10, 6);
    strategy.onDrag(posXAt(11.5));
    expect(presenter.duration).toBeCloseTo(12, 6);
  });

  it('keeps the end in place when the left edge settles', () => {
    const presenter = createPresenter({ start: 0, duration: 10 });
    const strategy = new ResizeDragStrategy(presenter);

    strategy.onDragStart(posXAt(0));
    strategy.onDrag(posXAt(1.234));
    expect(presenter.start).toBeCloseTo(1.234, 6);

    strategy.onDragEnd();
    expect(presenter.commitStretch).toHaveBeenCalledWith(0.88);
    expect(presenter.start).toBeCloseTo(1.2, 6);
    expect(presenter.start + presenter.duration).toBeCloseTo(10, 6);
  });

  it('shows how far it stretches beside the edge being dragged, so a long clip shows it too', () => {
    const overlay = { show: vi.fn(), update: vi.fn(), hide: vi.fn() };
    const right = new ResizeDragStrategy(createPresenter({ duration: 10 }), overlay);
    right.onDragStart(posXAt(10));
    right.onDrag(posXAt(11));
    expect(overlay.show).toHaveBeenLastCalledWith('end');

    const left = new ResizeDragStrategy(createPresenter({ duration: 10 }), overlay);
    left.onDragStart(posXAt(0));
    left.onDrag(posXAt(1));
    expect(overlay.show).toHaveBeenLastCalledWith('start');
  });

  it('stretches nothing on a click on the handle', () => {
    const presenter = createPresenter();

    new ResizeDragStrategy(presenter).onDragEnd();

    expect(presenter.commitStretch).not.toHaveBeenCalled();
  });
});
