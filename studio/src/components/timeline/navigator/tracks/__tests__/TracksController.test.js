import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** Clips on screen, by id: what the controller drew */
const drawn = vi.hoisted(() => new Map());

vi.mock('../../../../../lib', async importOriginal => ({
  ...(await importOriginal()),
  // 10 px a second
  getTimeFromPosX: posX => posX / 10,
  getTimelinePosXFromClientX: clientX => clientX
}));

vi.mock('../../../../../services/SnappingService', () => ({
  default: { registerSnapPoints: vi.fn(), clearSnapPoints: vi.fn() }
}));

vi.mock('../TracksEventHandler', () => ({
  default: class {
    destroy = vi.fn();
  }
}));

/** A clip on screen without audio: records what the project tells it */
vi.mock('../TrackPresenter', async () => {
  const { selectors } = await import('../../../../../project');

  return {
    default: class {
      constructor(clip, $row) {
        this.clip = clip;
        this.updates = [];
        this.$root = document.createElement('div');
        this.$root.className = 'track-content';
        this.$root.setAttribute('data-zone-id', clip.id);
        $row.append(this.$root);
        drawn.set(clip.id, this);
      }
      getId = () => this.clip.id;
      getClip = () => this.clip;
      getStart = () => this.clip.start;
      getDuration = () => selectors.clipDuration(this.clip);
      isMuted = () => this.clip.muted;
      update(clip, options) {
        this.clip = clip;
        this.updates.push(options);
      }
      getRoot = () => this.$root;
      getPreviousId = () => null;
      getNextId = () => null;
      setPreviousId() {}
      setNextId() {}
      zoom() {}
      select() {}
      deselect() {}
      setContainerCallbacks() {}
      clean = () => Promise.resolve(true);
      destroy() {
        drawn.delete(this.clip.id);
      }
    }
  };
});

import TracksController from '../TracksController';
import { createProject, project } from '../../../../../project';
import * as CutService from '../../../../../services/CutService';
import audioEngine from '../../../../../services/audioEngine';
import uiStore from '../../../../../store/uiStore';

const ruler = { getMaxWidth: () => 1000, getPosX: () => 0, getScale: () => 0.1 };
const SONG = { id: 'song.wav', label: 'Song', duration: 10 };

describe('TracksController', () => {
  let $parent;
  let controller;
  let callbacks;
  const hueOf = rowId =>
    $parent
      .querySelector(`.zones[data-zone-group="${rowId}"]`)
      .style.getPropertyValue('--clip-hue');
  const rows = () =>
    [...$parent.querySelectorAll('.zones')].map($row => $row.getAttribute('data-zone-group'));
  const rowOf = clipId => drawn.get(clipId).$root.parentNode.getAttribute('data-zone-group');
  const clips = () => Object.values(project.getProject().clips);

  beforeEach(async () => {
    drawn.clear();
    $parent = document.createElement('div');
    document.body.append($parent);
    callbacks = {
      onMove: vi.fn(),
      onSetMenu: vi.fn(),
      onRevealSelection: vi.fn(),
      onTracksChange: vi.fn()
    };
    project.load(createProject());
    controller = new TracksController($parent, callbacks);
    await controller.init(ruler);
  });

  afterEach(() => {
    controller.destroy();
    $parent.remove();
  });

  it('draws the rows and clips of the project, and follows its changes', () => {
    project.load({
      ...createProject(),
      rows: [{ id: 'r1' }, { id: 'r2' }],
      clips: {
        a: {
          id: 'a',
          rowId: 'r2',
          audioId: 'song.wav',
          label: '',
          start: 0,
          source: { start: 0, end: 4 },
          stretch: 1,
          pitch: 0,
          gain: 1,
          pan: 0,
          muted: false,
          fadeIn: 0,
          fadeOut: 0,
          fadeInCurve: 'log',
          fadeOutCurve: 'log'
        }
      }
    });

    expect(rows()).toEqual(['r1', 'r2']);
    expect(rowOf('a')).toBe('r2');

    project.execute({ type: 'clip.move', clipId: 'a', start: 2, rowId: 'r1' });
    expect(rowOf('a')).toBe('r1');
    expect(drawn.get('a').clip.start).toBe(2);

    project.execute({ type: 'row.move', rowId: 'r2', index: 0 });
    expect(rows()).toEqual(['r2', 'r1']);
    // The hue goes with the place, not the row: the first row is always the first hue
    expect(hueOf('r2')).toBe('var(--track-hue-1)');
    expect(hueOf('r1')).toBe('var(--track-hue-2)');

    project.execute({ type: 'clip.remove', clipId: 'a' });
    expect(drawn.has('a')).toBe(false);
    expect(callbacks.onTracksChange).toHaveBeenCalled();
  });

  it('shows the cut being drawn on the clip, until the controller goes', () => {
    controller.addFromLibrary([SONG]);
    const [clip] = drawn.values();
    const overlay = () => clip.$root.querySelector('.cut-zone-overlay');

    try {
      CutService.activate();
      CutService.setStart(10, clip, 10);
      CutService.setEnd(40, 40);
      expect(overlay().classList.contains('ready')).toBe(true);
      expect(overlay().classList.contains('hide')).toBe(false);

      CutService.cancel();
      expect(overlay()).toBeNull();

      controller.destroy();
      CutService.activate();
      CutService.setStart(10, clip, 10);
      expect(overlay()).toBeNull();
    } finally {
      CutService.deactivate();
    }
  });

  it('puts each song from the library on a row of its own, in one undo step', () => {
    controller.addFromLibrary([SONG, { ...SONG, id: 'other.wav' }]);

    expect(rows()).toHaveLength(2);
    expect(clips().map(clip => [clip.audioId, clip.source.end])).toEqual([
      ['song.wav', 10],
      ['other.wav', 10]
    ]);

    project.undo();
    expect(rows()).toHaveLength(0);
    expect(drawn.size).toBe(0);
  });

  const STEMS = [
    { id: 'vocals.wav', label: 'Song – Vocals', duration: 10, stem: 'vocals' },
    { id: 'drums.wav', label: 'Song – Drums', duration: 10, stem: 'drums' }
  ];

  it("puts a song's stems in place of each of its clips, aligned, in one undo step", () => {
    controller.addFromLibrary([SONG], { start: 4 });
    controller.addFromLibrary([SONG], { start: 30 });
    const before = project.getProject();

    controller.placeStems('song.wav', STEMS);

    expect(clips().some(clip => clip.audioId === 'song.wav')).toBe(false);
    expect(
      clips()
        .map(clip => [clip.audioId, clip.start])
        .sort()
    ).toEqual([
      ['drums.wav', 30],
      ['drums.wav', 4],
      ['vocals.wav', 30],
      ['vocals.wav', 4]
    ]);
    expect(rows()).toHaveLength(4);
    // One bus per stem, shared by both pieces of the song
    const busOf = audioId => [
      ...new Set(
        clips()
          .filter(clip => clip.audioId === audioId)
          .map(clip => clip.output)
      )
    ];
    expect(busOf('vocals.wav')).toHaveLength(1);
    expect(busOf('drums.wav')).toHaveLength(1);
    expect(project.getProject().buses.map(bus => bus.id)).toEqual([
      ...busOf('vocals.wav'),
      ...busOf('drums.wav'),
      'master'
    ]);
    // Each shows what it carries
    expect(project.getProject().buses.map(bus => bus.icon)).toEqual(['voice', 'drums', undefined]);

    project.undo();
    expect(project.getProject()).toEqual(before);
  });

  it("puts a song's stems on rows of their own when the song is not on the timeline, a bus each", () => {
    controller.placeStems('song.wav', STEMS);

    expect(clips().map(clip => [clip.audioId, clip.start])).toEqual([
      ['vocals.wav', 0],
      ['drums.wav', 0]
    ]);
    expect(rows()).toHaveLength(2);
    const buses = project.getProject().buses;
    expect(buses.map(bus => bus.name)).toEqual([...STEMS.map(stem => stem.label), 'Master']);
    expect(buses.map(bus => bus.icon)).toEqual(['voice', 'drums', undefined]);
    expect(clips().map(clip => clip.output)).toEqual(buses.slice(0, 2).map(bus => bus.id));
    project.undo();
    expect(project.getProject().buses.map(bus => bus.id)).toEqual(['master']);
  });

  it('plays the mix with the buses soloed in the session: what they do not hear is muted', () => {
    controller.addFromLibrary([SONG, { ...SONG, id: 'other.wav' }]);
    project.execute({ type: 'bus.add', bus: { id: 'b', name: 'B', kind: 'bus' } });
    const [first, second] = clips();
    project.execute({ type: 'clip.setOutput', clipId: first.id, output: 'b' });
    const setMix = vi.spyOn(audioEngine, 'setMix');
    const muted = () => [first.id, second.id].map(id => setMix.mock.lastCall?.[0].clips[id].muted);

    uiStore.actions.setSolo('b', true);
    expect(muted()).toEqual([false, true]);
    uiStore.actions.clearSolo();
    expect(muted()).toEqual([false, false]);
    setMix.mockRestore();
  });

  it('puts songs dropped on a row on that row, where they were dropped', () => {
    controller.addFromLibrary([SONG]);
    const [rowId] = rows();

    controller.addFromLibrary([SONG], { start: 12, rowId });

    expect(rows()).toEqual([rowId]);
    expect(clips().map(clip => clip.start)).toEqual([0, 12]);
  });

  it('removes a clip with its row when it was the last one there; undo brings both back', async () => {
    controller.addFromLibrary([SONG]);
    const [clip] = clips();

    await controller.remove(clip.id);

    expect(rows()).toEqual([]);
    project.undo();
    expect(rows()).toEqual([clip.rowId]);
    expect(rowOf(clip.id)).toBe(clip.rowId);
  });

  it('splits a clip where it was clicked and selects the second piece', () => {
    controller.addFromLibrary([SONG]);
    const select = vi.spyOn(controller, 'select');

    // 40 px = 4 s
    expect(controller.splitAt(drawn.get(clips()[0].id), 40)).toBe(true);

    const pieces = clips().sort((a, b) => a.start - b.start);
    expect(pieces.map(piece => [piece.start, piece.source.start, piece.source.end])).toEqual([
      [0, 0, 4],
      [4, 4, 10]
    ]);
    expect(select).toHaveBeenCalledWith(pieces[1].id);
  });

  it('moves a dragged clip to a new row where it was dropped, and drops the row it left', () => {
    controller.addFromLibrary([SONG, { ...SONG, id: 'other.wav' }]);
    const [first, second] = rows();
    const clip = clips().find(c => c.rowId === second);
    const zone = drawn.get(clip.id);
    zone.getStart = () => 3;

    controller.commitMove(zone, {
      group: null,
      isNewRow: true,
      insertBefore: $parent.querySelector(`[data-zone-group="${first}"]`)
    });

    const moved = project.getProject().clips[clip.id];
    expect(moved.start).toBe(3);
    expect(rows()).toEqual([moved.rowId, first]);
  });

  it('draws the clip back where the project has it when a change is refused', () => {
    controller.addFromLibrary([SONG]);
    const zone = drawn.get(clips()[0].id);

    // Too close to the start to split
    expect(controller.splitAt(zone, 0.5)).toBe(false);

    expect(zone.updates.at(-1)).toEqual({ force: true });
  });

  it('reveals the clip the user picked, not one selected by code', () => {
    controller.addFromLibrary([SONG]);
    const [clip] = clips();

    controller.select(clip.id);
    expect(callbacks.onRevealSelection).not.toHaveBeenCalled();

    controller.select(clip.id, { reveal: true });
    expect(callbacks.onRevealSelection).toHaveBeenCalledTimes(1);
  });
});
