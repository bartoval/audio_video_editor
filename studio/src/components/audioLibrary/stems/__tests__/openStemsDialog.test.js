import { describe, it, expect, afterEach } from 'vitest';
import { openStemsDialog } from '../openStemsDialog';
import { LABEL } from '../../../../config/constants';

describe('openStemsDialog', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });

  const $ = selector => document.querySelector(selector);
  const button = label =>
    [...document.querySelectorAll('dialog button')].find($button => $button.textContent === label);
  const notes = () => [...document.querySelectorAll('.stems-dialog__note')];

  it('says the stems take the place of the song on the timeline, and separates', async () => {
    const confirmed = openStemsDialog({ name: 'My Song', clipCount: 2, engine: 'gpu' });

    expect($('.stems-dialog__timeline').textContent).toBe(LABEL.STEMS_REPLACE(2));
    // On the GPU, with its model here: nothing more to say
    expect(notes()).toEqual([]);
    button(LABEL.STEMS_SEPARATE).click();

    expect(await confirmed).toBe(true);
  });

  it('says where the stems go when the song is not on the timeline', () => {
    openStemsDialog({ name: 'My Song', clipCount: 0, engine: 'gpu' });

    expect($('.stems-dialog__timeline').textContent).toBe(LABEL.STEMS_NOT_ON_TIMELINE);
  });

  it('warns that the CPU is slower, and says the model it downloads first', () => {
    openStemsDialog({
      name: 'My Song',
      clipCount: 1,
      engine: 'cpu',
      download: 304321552
    });

    const [warning, download] = notes();
    expect(warning.classList.contains('stems-dialog__note--warning')).toBe(true);
    expect(warning.textContent.trim()).toBe(LABEL.STEMS_ON_CPU);
    expect(download.textContent.trim()).toBe(LABEL.STEMS_DOWNLOAD_FIRST(290));
  });

  it('resolves false when cancelled', async () => {
    const confirmed = openStemsDialog({ name: 'My Song', clipCount: 1, engine: 'gpu' });
    button(LABEL.CANCEL).click();

    expect(await confirmed).toBe(false);
  });
});
