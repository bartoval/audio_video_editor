import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import LibraryPresenter from '../LibraryPresenter';

describe('LibraryPresenter', () => {
  let $parent;

  beforeEach(() => {
    $parent = document.createElement('div');
    document.body.append($parent);
  });

  afterEach(() => {
    $parent.remove();
  });

  it('plays the library files without adding an element to the page', () => {
    const before = document.querySelectorAll('audio').length;
    const library = new LibraryPresenter($parent);

    expect(document.querySelectorAll('audio')).toHaveLength(before);
    library.destroy();
  });

  it('leaves nothing behind when destroyed', () => {
    const library = new LibraryPresenter($parent);
    expect($parent.children.length).toBeGreaterThan(0);

    library.destroy();

    expect($parent.children).toHaveLength(0);
  });
});
