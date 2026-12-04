import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { initStoreConnectors, destroyStoreConnectors } from '../storeConnectors';
import uiStore from '../uiStore';

describe('store connectors', () => {
  let $studio;

  beforeEach(() => {
    $studio = document.createElement('div');
    $studio.className = 'studio';
    document.body.append($studio);
    initStoreConnectors();
  });

  afterEach(() => {
    destroyStoreConnectors();
    uiStore.actions.setDraggingAudio(false);
    $studio.remove();
  });

  it('marks the page while library audio is dragged', () => {
    uiStore.actions.setDraggingAudio(true);
    expect($studio.classList.contains('is-dragging')).toBe(true);

    uiStore.actions.setDraggingAudio(false);
    expect($studio.classList.contains('is-dragging')).toBe(false);
  });
});
