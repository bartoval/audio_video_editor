// @ts-check

/**
 * Store Connectors - reflect store state on the page (body classes)
 */
import { CSS_CLASS, SELECTOR } from '../config/ui';

import uiStore from './uiStore';
import { project } from '../project';

let unsubscribers = [];

export function initStoreConnectors() {
  unsubscribers = [connectToolModeEffect(), connectVideoClassEffect(), connectDraggingAudio()];
}

export function destroyStoreConnectors() {
  unsubscribers.forEach(unsub => unsub());
  unsubscribers = [];
}

function connectToolModeEffect() {
  let previousMode = null;

  return uiStore.subscribe(state => {
    const { toolMode } = state;

    if (toolMode === previousMode) {
      return;
    }

    const { classList } = document.body;

    if (previousMode) {
      classList.remove(`tool-${previousMode}`);
    }

    if (toolMode) {
      classList.add(`tool-${toolMode}`);
    }

    // Any tool on: the clips take its pointer
    classList.toggle('tool-active', Boolean(toolMode));

    previousMode = toolMode;
  });
}

/** Library audio being dragged: the page shows where it can drop (.studio.is-dragging) */
function connectDraggingAudio() {
  const $root = document.querySelector(SELECTOR.STUDIO);

  return uiStore.subscribe(({ draggingAudio }) => {
    $root?.classList.toggle(CSS_CLASS.IS_DRAGGING, draggingAudio);
  });
}

function connectVideoClassEffect() {
  let previousHasVideo = null;
  const $root = document.querySelector(SELECTOR.STUDIO);

  const follow = current => {
    const hasVideo = Boolean(current.video);

    if (hasVideo === previousHasVideo) {
      return;
    }

    if (hasVideo) {
      $root?.classList.add(CSS_CLASS.HAS_VIDEO);
    } else {
      $root?.classList.remove(CSS_CLASS.HAS_VIDEO);
    }

    previousHasVideo = hasVideo;
  };

  follow(project.getProject());

  return project.subscribe(follow);
}
