import { describe, it, expect, vi, afterEach } from 'vitest';
import { createItemRenderer, setStemsProgress } from '../createItemRenderer';
import { LABEL } from '../../../../config/constants';

const item = {
  id: 'song.mp3',
  name: 'Song',
  duration: 1000,
  durationFormatted: '00:01',
  format: 'mp3'
};

describe('createItemRenderer download menu', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const openMenu = (onDownload, onGetStemsProgress, handlers = {}) => {
    const $item = createItemRenderer({ onDownload, onGetStemsProgress, ...handlers }).render(
      item,
      0,
      false
    );
    document.body.appendChild($item);
    $item.querySelector('.audio-menu').click();

    return [...document.querySelectorAll('[role="menuitem"]')];
  };

  it('offers the original file, WAV and Delete: the stems have a button of their own', () => {
    const ids = openMenu(vi.fn()).map($button => $button.dataset.id);

    expect(ids).toEqual(['original', 'wav', 'delete']);
  });

  it('reports the chosen format for the item', () => {
    const onDownload = vi.fn();
    const wav = openMenu(onDownload).find($button => $button.dataset.id === 'wav');

    wav.click();

    expect(onDownload).toHaveBeenCalledWith(item, 'wav');
  });
});

describe('createItemRenderer stems', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const render = (data, handlers) => {
    const $item = createItemRenderer(handlers).render(data, 0, false);
    document.body.appendChild($item);
    return $item;
  };

  it('drags the stems of a song made into stems, never the song', () => {
    const stemTracks = [{ id: 'song-drums.wav', label: 'Song – Drums', duration: 12 }];
    const $item = render(item, { onGetStemCount: () => 4, onGetStemTracks: () => stemTracks });
    const setData = vi.fn();

    const event = new Event('dragstart');
    event.dataTransfer = { setData, effectAllowed: '' };
    $item.dispatchEvent(event);

    expect(JSON.parse(setData.mock.calls[0][1])).toEqual(stemTracks);
  });

  it('turns Stems off while a separation starts or runs, one at a time', () => {
    const $item = render(item, { onGetStemCount: () => 0, onIsStemsBusy: () => true });

    expect($item.querySelector('[data-ref="stems"]').disabled).toBe(true);
  });

  it('separates a song from a button beside its menu, in sight', () => {
    const onSeparateStems = vi.fn();
    const $item = render(item, { onSeparateStems, onGetStemCount: () => 0 });
    const $stems = $item.querySelector('.library-actions-col [data-ref="stems"]');

    expect($stems.textContent.trim()).toBe(LABEL.LIBRARY_STEMS);
    expect($stems.dataset.tooltip).toBe(LABEL.SEPARATE_STEMS);
    $stems.click();
    expect(onSeparateStems).toHaveBeenCalledWith(item);
  });

  it('opens and closes the stems under a song once they are made', () => {
    const onToggleStems = vi.fn();
    const $item = render(item, {
      onToggleStems,
      onGetStemCount: () => 4,
      onAreStemsOpen: () => false
    });
    const $stems = $item.querySelector('[data-ref="stems"]');

    expect($stems.textContent.trim()).toBe(LABEL.LIBRARY_STEMS_COUNT(4));
    // In the hue of made stems, not of the button that makes them
    expect($stems.classList.contains('is-made')).toBe(true);
    // Made into stems, the song counts as gone: no menu, nothing to play
    expect($item.querySelector('.audio-menu')).toBeNull();
    expect($item.querySelector('.library-menu-slot')).not.toBeNull();
    expect($item.querySelector('.audio-play')).toBeNull();
    expect($stems.getAttribute('aria-expanded')).toBe('false');
    $stems.click();
    expect(onToggleStems).toHaveBeenCalledWith(item.id);
  });

  it('has no stems button on a stem; under its song, set in and named only by its stem', () => {
    const stem = { ...item, name: 'Song – Vocals', stem: 'vocals', stemOf: 'song.wav' };
    const $item = render({ ...stem, underSong: true }, {});
    const $name = $item.querySelector('.library-track-name');

    expect($item.querySelector('[data-ref="stems"]')).toBeNull();
    expect($item.classList.contains('library-item--stem')).toBe(true);
    expect($item.dataset.stem).toBe('vocals');
    expect($name.textContent).toBe(LABEL.STEM_NAMES.vocals);
    expect($name.dataset.tooltip).toBe('Song – Vocals');
    // The song's format and length are not said again
    expect($item.querySelector('.library-meta-row')).toBeNull();
    expect($item.querySelector('.library-time-col').textContent).toBe('');
  });

  it('keeps the whole name of a stem whose song left the library, as a song', () => {
    const $item = render({ ...item, name: 'Lost – Bass', stem: 'bass', stemOf: 'gone.wav' }, {});

    expect($item.querySelector('[data-ref="stems"]')).toBeNull();
    expect($item.classList.contains('library-item--stem')).toBe(false);
    expect($item.querySelector('.library-track-name').textContent).toBe('Lost – Bass');
  });

  it('cancels a separation from its progress', () => {
    const onCancelStems = vi.fn();
    const $item = render(item, { onCancelStems, onGetStemsProgress: () => ({ progress: 0.3 }) });

    $item.querySelector('[data-ref="cancelStems"]').click();
    expect(onCancelStems).toHaveBeenCalledWith(item.id);
  });
});

describe('createItemRenderer delete', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const openMenu = selected => {
    const onDeleteItem = vi.fn();
    const onDownload = vi.fn();
    const $item = createItemRenderer({
      onDeleteItem,
      onDownload,
      onGetSelectedTracks: () => selected
    }).render(item, 0, false);
    document.body.appendChild($item);
    $item.querySelector('.audio-menu').click();
    const $delete = [...document.querySelectorAll('[role="menuitem"]')].at(-1);

    return { $item, $delete, onDeleteItem, onDownload };
  };

  it('lives only in the menu, not as a button on the row', () => {
    const { $item } = openMenu([]);
    const $buttons = [...$item.querySelector('.library-actions-col').querySelectorAll('button')];

    // The row's own buttons: its stems and its menu, never a delete
    expect($buttons.map($button => $button.dataset.ref ?? 'menu')).toEqual(['stems', 'menu']);
  });

  it('deletes the item it was opened from', () => {
    const { $delete, onDeleteItem, onDownload } = openMenu([]);

    expect($delete.textContent).toContain(LABEL.LIBRARY_DELETE);
    $delete.click();

    expect(onDeleteItem).toHaveBeenCalledWith(item.id, item.name);
    expect(onDownload).not.toHaveBeenCalled();
  });

  it('deletes only its own item, even when it is one of several selected', () => {
    const { $delete, onDeleteItem } = openMenu([{ id: item.id }, { id: 'other.wav' }]);

    expect($delete.textContent.trim()).toBe(LABEL.LIBRARY_DELETE);
    $delete.click();

    expect(onDeleteItem).toHaveBeenCalledWith(item.id, item.name);
  });
});

describe('stems progress on a library item', () => {
  const progressOf = $item => $item.querySelector('.library-item-progress');

  it('shows under the name, in place of the meta row, and goes when done', () => {
    const $item = createItemRenderer({}).render(item, 0, false);
    expect(progressOf($item).hidden).toBe(true);

    setStemsProgress($item, { progress: 0.42 });
    expect(progressOf($item).hidden).toBe(false);
    expect($item.classList.contains('is-separating')).toBe(true);
    expect(progressOf($item).textContent.replace(/\s+/g, ' ').trim()).toBe(
      `${LABEL.STEMS_RUNNING} 42%`
    );
    expect(progressOf($item).querySelector('progress').value).toBeCloseTo(0.42);

    setStemsProgress($item, null);
    expect(progressOf($item).hidden).toBe(true);
    expect($item.classList.contains('is-separating')).toBe(false);
  });

  it("shows the model's download first, in megabytes, then the separation", () => {
    const $item = createItemRenderer({}).render(item, 0, false);
    const megabyte = 2 ** 20;
    const text = () => progressOf($item).textContent.replace(/\s+/g, ' ').trim();
    const phaseIcon = () => progressOf($item).querySelector('[data-ref="phase-icon"]');

    setStemsProgress($item, {
      progress: 0,
      download: { received: 120 * megabyte, total: 290 * megabyte }
    });
    expect(text()).toBe(`${LABEL.STEMS_DOWNLOADING} 120 / 290 MB`);
    expect(progressOf($item).querySelector('progress').value).toBeCloseTo(120 / 290);
    expect(phaseIcon().classList.contains('icon-download')).toBe(true);

    setStemsProgress($item, { progress: 0.1 });
    expect(text()).toBe(`${LABEL.STEMS_RUNNING} 10%`);
    expect(phaseIcon().classList.contains('icon-download')).toBe(false);
  });

  it('is drawn with the progress the presenter knows, for items the list draws later', () => {
    const $item = createItemRenderer({ onGetStemsProgress: () => ({ progress: 0.5 }) }).render(
      item,
      0,
      false
    );

    expect(progressOf($item).hidden).toBe(false);
  });
});

describe('library item bars', () => {
  const item = { id: 'song.wav', name: 'Song', duration: 3000, durationFormatted: '00:03' };

  it('rests until its file plays, follows the sound while it does, and rests again', () => {
    const rows = createItemRenderer({});
    const $item = rows.render(item, 0, false);
    const spectrum = { bins: 128, read: vi.fn() };

    expect($item.querySelector('.library-wave-col .spectrum')).not.toBeNull();
    expect(spectrum.read).not.toHaveBeenCalled();

    rows.play($item, spectrum);
    expect(spectrum.read).toHaveBeenCalled();

    const reads = spectrum.read.mock.calls.length;
    rows.rest($item);
    rows.play($item, { bins: 128, read: vi.fn() });
    rows.rest($item);
    expect(spectrum.read).toHaveBeenCalledTimes(reads);
  });

  it('lets go of the bars when the list drops the row', () => {
    const rows = createItemRenderer({});
    const $item = rows.render(item, 0, false);

    rows.release($item);

    expect($item.querySelector('.spectrum')).toBeNull();
    expect(() => rows.play($item, { bins: 128, read: vi.fn() })).not.toThrow();
  });
});
