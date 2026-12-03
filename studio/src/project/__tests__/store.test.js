import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createProject, createProjectStore } from '..';

/** A project with one row */
const withRow = () => ({ ...createProject(), rows: [{ id: 'row-1' }] });

const addClip = (id, fields = {}) => ({
  type: 'clip.add',
  clip: { id, rowId: 'row-1', audioId: 'song.wav', source: { start: 0, end: 10 }, ...fields }
});

describe('project store', () => {
  let store;

  beforeEach(() => {
    store = createProjectStore(withRow());
  });

  describe('execute', () => {
    it('changes the project and tells the subscribers', () => {
      const listener = vi.fn();
      store.subscribe(listener);

      expect(store.execute(addClip('a'))).toEqual({ ok: true });

      expect(store.getProject().clips.a.audioId).toBe('song.wav');
      expect(listener).toHaveBeenCalledWith(store.getProject(), {
        type: 'execute',
        label: 'clip.add'
      });
    });

    it('never changes the project it was given', () => {
      const before = store.getProject();

      store.execute(addClip('a'));

      expect(before.clips).toEqual({});
      expect(store.getProject()).not.toBe(before);
    });

    it('says why a command cannot run, and changes nothing', () => {
      const before = store.getProject();

      expect(store.execute({ type: 'clip.fly' })).toEqual({
        ok: false,
        error: 'Unknown command "clip.fly"'
      });
      expect(store.execute(addClip('a', { rowId: 'nope' }))).toEqual({
        ok: false,
        error: 'clip.add: No row with id "nope"'
      });
      expect(store.getProject()).toBe(before);
      expect(store.canUndo()).toBe(false);
    });
  });

  describe('undo and redo', () => {
    it('undoes and redoes a step', () => {
      store.execute(addClip('a'));
      store.execute({ type: 'clip.move', clipId: 'a', start: 4 });

      store.undo();
      expect(store.getProject().clips.a.start).toBe(0);

      store.undo();
      expect(store.getProject().clips.a).toBeUndefined();

      store.redo();
      store.redo();
      expect(store.getProject().clips.a.start).toBe(4);
      expect(store.canRedo()).toBe(false);
    });

    it('redoes with the same ids, so later steps still find their clips', () => {
      store.execute(addClip('a'));
      store.execute({ type: 'clip.split', clipId: 'a', time: 4 });
      const ids = Object.keys(store.getProject().clips).sort();

      store.undo();
      store.redo();

      expect(Object.keys(store.getProject().clips).sort()).toEqual(ids);
    });

    it('drops what could be redone when something new is done', () => {
      store.execute(addClip('a'));
      store.undo();

      store.execute(addClip('b'));

      expect(store.canRedo()).toBe(false);
    });

    it('keeps a limited history', () => {
      store = createProjectStore(withRow(), { historyLimit: 2 });
      store.execute(addClip('a'));
      store.execute({ type: 'clip.move', clipId: 'a', start: 1 });
      store.execute({ type: 'clip.move', clipId: 'a', start: 2 });

      store.undo();
      store.undo();

      expect(store.undo()).toEqual({ ok: false, error: 'Nothing to undo' });
      expect(store.getProject().clips.a.start).toBe(0);
    });
  });

  describe('transaction', () => {
    it('is one undo step', () => {
      const listener = vi.fn();
      store.subscribe(listener);

      store.transaction('two clips', () => {
        store.execute(addClip('a'));
        store.execute(addClip('b'));
      });

      expect(listener).toHaveBeenCalledTimes(1);
      store.undo();
      expect(store.getProject().clips).toEqual({});
    });

    it('keeps nothing when one of its commands fails', () => {
      const before = store.getProject();

      const result = store.transaction('two clips', () => {
        store.execute(addClip('a'));
        store.execute(addClip('a'));
      });

      expect(result).toEqual({ ok: false, error: 'clip.add: A clip with id "a" exists' });
      expect(store.getProject()).toBe(before);
      expect(store.canUndo()).toBe(false);
    });

    it('keeps nothing when it throws', () => {
      const result = store.transaction('broken', () => {
        store.execute(addClip('a'));
        throw new Error('stop');
      });

      expect(result).toEqual({ ok: false, error: 'stop' });
      expect(store.getProject().clips).toEqual({});
    });
  });

  it('keeps facts that cannot be undone out of the history', () => {
    const listener = vi.fn();
    store.subscribe(listener);

    store.execute(
      { type: 'project.setVideo', video: { duration: 30, displayAspectRatio: '16:9' } },
      { record: false }
    );

    expect(store.getProject().video).toEqual({ duration: 30, displayAspectRatio: '16:9' });
    expect(listener).toHaveBeenCalled();
    expect(store.canUndo()).toBe(false);
  });

  describe('unsaved changes', () => {
    it('counts changes since the project was loaded or saved', () => {
      expect(store.isDirty()).toBe(false);

      store.execute(addClip('a'));
      expect(store.isDirty()).toBe(true);

      store.markSaved();
      expect(store.isDirty()).toBe(false);

      store.execute({ type: 'clip.move', clipId: 'a', start: 3 });
      store.undo();
      expect(store.isDirty()).toBe(false);

      store.undo();
      expect(store.isDirty()).toBe(true);
    });

    it('starts over when another project is loaded', () => {
      store.execute(addClip('a'));

      store.load(withRow());

      expect(store.isDirty()).toBe(false);
      expect(store.canUndo()).toBe(false);
    });
  });
});
