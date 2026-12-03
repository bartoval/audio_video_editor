import { describe, it, expect, afterEach } from 'vitest';
import LibraryView from '../LibraryView';
import { UPLOAD } from '../../../config/ui';

describe('LibraryView', () => {
  let parent;

  afterEach(() => parent?.remove());

  it('offers the audio formats the library imports, for files and folders', () => {
    parent = document.createElement('div');
    document.body.appendChild(parent);
    new LibraryView(parent).mount();

    const accepts = Array.from(parent.querySelectorAll('input[type="file"]'), input =>
      input.getAttribute('accept')
    );

    expect(accepts).toEqual([UPLOAD.AUDIO_EXTENSIONS.join(','), UPLOAD.AUDIO_EXTENSIONS.join(',')]);
  });
});
