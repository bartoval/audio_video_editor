import { describe, it, expect, vi } from 'vitest';

vi.mock('../../../services/api', () => ({
  getAudioList: vi.fn().mockResolvedValue({}),
  deleteAudioLibraryItem: vi.fn().mockResolvedValue({ status: 'deleted' })
}));

vi.mock('../../../services/workspace', () => ({
  getUuid: () => '0'
}));

import LibraryModel from '../LibraryModel';

describe('LibraryModel events', () => {
  it('emits removed when deleteItem is called', async () => {
    const model = new LibraryModel();
    // Mock API call
    const removeSpy = vi.spyOn(model, 'removeItem').mockImplementation(() => {});

    const cb = vi.fn();
    model.on('removed', cb);
    await model.deleteItem('test-id');

    expect(removeSpy).toHaveBeenCalledWith('test-id');
    expect(cb).toHaveBeenCalledWith({ id: 'test-id' });
  });
});

describe('LibraryModel stems', () => {
  const songs = [
    { id: 'b.wav', name: 'B song' },
    { id: 'a.wav', name: 'A song' },
    { id: 'a-vocals.wav', name: 'A song – Vocals', stem: 'vocals', stemOf: 'a.wav' },
    { id: 'a-drums.wav', name: 'A song – Drums', stem: 'drums', stemOf: 'a.wav' },
    { id: 'lost.wav', name: 'Lost – Bass', stem: 'bass', stemOf: 'gone.wav' }
  ];
  const ids = model => model.getItems().map(item => item.id);

  it("lists a song's stems under it, open at first, in the separation's order", () => {
    const model = new LibraryModel();
    model.setItems(songs);

    // A stem whose song left the library is listed as a song
    expect(model.areStemsOpen('a.wav')).toBe(true);
    expect(ids(model)).toEqual(['a.wav', 'a-drums.wav', 'a-vocals.wav', 'b.wav', 'lost.wav']);
    expect(model.stemsOf('a.wav').map(item => item.stem)).toEqual(['drums', 'vocals']);
    // Marked as under their song; the lost one is listed as a song
    expect(model.getItems().map(item => Boolean(item.underSong))).toEqual([
      false,
      true,
      true,
      false,
      false
    ]);

    model.toggleStems('a.wav');
    expect(model.areStemsOpen('a.wav')).toBe(false);
    expect(ids(model)).toEqual(['a.wav', 'b.wav', 'lost.wav']);

    model.toggleStems('a.wav');
    expect(ids(model)).toEqual(['a.wav', 'a-drums.wav', 'a-vocals.wav', 'b.wav', 'lost.wav']);
  });

  it('counts a song made into stems as gone: its row stands for its stems', () => {
    const model = new LibraryModel();
    model.setItems(songs);

    expect(model.isReplaced('a.wav')).toBe(true);
    expect(model.isReplaced('b.wav')).toBe(false);
    // b, the lost stem, a's two stems; not a itself
    expect(model.getItemCount()).toBe(4);
    model.toggleStems('a.wav');
    expect(model.getItemCount()).toBe(4);

    model.toggleSelection('a.wav');
    expect(model.getSelectedIds().sort()).toEqual(['a-drums.wav', 'a-vocals.wav']);
    expect(model.isSelected('a.wav')).toBe(true);

    model.toggleSelection('a-drums.wav');
    expect(model.isSelected('a.wav')).toBe(false);
    model.toggleSelection('a.wav');
    expect(model.getSelectedCount()).toBe(2);
    model.toggleSelection('a.wav');
    expect(model.getSelectedCount()).toBe(0);

    model.selectAll();
    expect(model.getSelectedIds()).not.toContain('a.wav');
    expect(model.isAllSelected()).toBe(true);
  });

  it('deletes a song made into stems with the last of them, not before', async () => {
    const model = new LibraryModel();
    model.setItems(songs);

    await model.deleteItem('a-drums.wav');
    expect(model.getItemById('a.wav')).toBeDefined();

    await model.deleteItem('a-vocals.wav');
    expect(model.getItemById('a.wav')).toBeUndefined();
    expect(ids(model)).toEqual(['b.wav', 'lost.wav']);
  });
});
