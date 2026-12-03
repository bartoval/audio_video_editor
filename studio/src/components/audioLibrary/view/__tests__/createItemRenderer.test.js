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

  const openMenu = (onDownload, onGetStemsProgress) => {
    const $item = createItemRenderer({ onDownload, onGetStemsProgress }).render(item, 0, false);
    document.body.appendChild($item);
    $item.querySelector('.audio-menu').click();

    return [...document.querySelectorAll('[role="menuitem"]')];
  };

  it('offers the original file, WAV and stems, and no longer MP3', () => {
    const ids = openMenu(vi.fn()).map($button => $button.dataset.id);

    expect(ids).toEqual(['original', 'wav', 'stems']);
  });

  it('reports the chosen format for the item', () => {
    const onDownload = vi.fn();
    const wav = openMenu(onDownload).find($button => $button.dataset.id === 'wav');

    wav.click();

    expect(onDownload).toHaveBeenCalledWith(item, 'wav');
  });

  it('offers no separation of a stem', () => {
    const $item = createItemRenderer({ onDownload: vi.fn() }).render(
      { ...item, stem: 'vocals', stemOf: 'song.wav' },
      0,
      false
    );
    document.body.appendChild($item);
    $item.querySelector('.audio-menu').click();
    const ids = [...document.querySelectorAll('[role="menuitem"]')].map($b => $b.dataset.id);

    expect(ids).toEqual(['original', 'wav']);
  });

  it('offers to cancel the stems while they are being separated', () => {
    const onDownload = vi.fn();
    const items = openMenu(onDownload, () => 0.3);

    expect(items.map($button => $button.dataset.id)).toEqual(['original', 'wav', 'cancel-stems']);
    items.at(-1).click();
    expect(onDownload).toHaveBeenCalledWith(item, 'cancel-stems');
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

describe('library item waveform', () => {
  const item = { id: 'song.wav', name: 'Song', duration: 3000, durationFormatted: '00:03' };

  it("draws the file's stored peaks, asked for by its id", async () => {
    const source = { duration: 3, read: vi.fn(() => new Float32Array(2)) };
    const onGetWaveformSource = vi.fn(async () => source);
    const $item = createItemRenderer({ onGetWaveformSource }).render(item, 0, false);

    expect(onGetWaveformSource).toHaveBeenCalledWith('song.wav');
    expect($item.querySelector('.library-wave-col .waveform')).not.toBeNull();
  });

  it('lets go of the waveform when the list drops the row, even before its peaks arrive', async () => {
    let arrive;
    const rows = createItemRenderer({
      onGetWaveformSource: () => new Promise(resolve => (arrive = resolve))
    });
    const $item = rows.render(item, 0, false);

    rows.release($item);
    arrive({ duration: 3, read: vi.fn() });
    await Promise.resolve();

    expect(() => rows.release($item)).not.toThrow();
  });
});
