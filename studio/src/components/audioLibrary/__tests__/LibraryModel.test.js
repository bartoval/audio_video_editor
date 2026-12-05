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

  it("lists a song's stems under it, closed at first, in the separation's order", () => {
    const model = new LibraryModel();
    model.setItems(songs);

    // A stem whose song left the library is listed as a song
    expect(ids(model)).toEqual(['a.wav', 'b.wav', 'lost.wav']);
    expect(model.stemsOf('a.wav').map(item => item.stem)).toEqual(['drums', 'vocals']);

    model.toggleStems('a.wav');
    expect(model.areStemsOpen('a.wav')).toBe(true);
    expect(ids(model)).toEqual(['a.wav', 'a-drums.wav', 'a-vocals.wav', 'b.wav', 'lost.wav']);

    model.toggleStems('a.wav');
    expect(ids(model)).toEqual(['a.wav', 'b.wav', 'lost.wav']);
  });
});
