/** Empty state factory - placeholder UI when no video is loaded */
import { createElement, createVisibilityMixin } from '../../../../lib';
import { LABEL } from '../../../../config/constants';
import { CSS_CLASS } from '../../../../config/ui';
import { icon } from '../../../../ui';

export function createEmptyState($parent) {
  let handlers = {};

  const $el = createElement('div', {
    className: CSS_CLASS.VIDEO_EMPTY_STATE,
    html: `
      ${icon('camera-video')}
      <p>${LABEL.NO_VIDEO}</p>
      <button class="video-import-btn">
        ${icon('upload')}
        <span>${LABEL.IMPORT_VIDEO}</span>
      </button>
    `,
    parent: $parent
  });

  $el.addEventListener('click', event => {
    const $btn = event.target.closest('button');
    if ($btn) {
      handlers.onImport?.();
    }
  });

  return {
    el: $el,
    bind(newHandlers) {
      handlers = newHandlers;
    },
    ...createVisibilityMixin($el)
  };
}
