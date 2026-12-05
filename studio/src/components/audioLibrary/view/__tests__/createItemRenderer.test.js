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
    expect($stems.getAttribute('aria-expanded')).toBe('false');
    $stems.click();
    expect(onToggleStems).toHaveBeenCalledWith(item.id);
  });

  it('has no stems button on a stem, which is marked as one', () => {
    const $item = render({ ...item, stem: 'vocals', stemOf: 'song.wav' }, {});

    expect($item.querySelector('[data-ref="stems"]')).toBeNull();
    expect($item.classList.contains('library-item--stem')).toBe(true);
    expect($item.dataset.stem).toBe('vocals');
  });

  it('cancels a separation from its progress', () => {
    const onCancelStems = vi.fn();
    const $item = render(item, { onCancelStems, onGetStemsProgress: () => 0.3 });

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

    setStemsProgress($item, 0.42);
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

  it('is drawn with the progress the presenter knows, for items the list draws later', () => {
    const $item = createItemRenderer({ onGetStemsProgress: () => 0.5 }).render(item, 0, false);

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
