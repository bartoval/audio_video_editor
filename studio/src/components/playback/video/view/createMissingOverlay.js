/** Missing video overlay - the project has a video that is not on this device */
import { createElement, createVisibilityMixin } from '../../../../lib';
import { LABEL } from '../../../../config/constants';
import { CSS_CLASS } from '../../../../config/ui';
import { icon } from '../../../../ui';

export function createMissingOverlay($parent) {
  const $el = createElement('div', {
    className: `${CSS_CLASS.VIDEO_MISSING_OVERLAY} ${CSS_CLASS.HIDE}`,
    html: `
      <div class="video-missing-content">
        ${icon('cloud-slash')}
        <span>${LABEL.VIDEO_MISSING}</span>
      </div>
    `,
    parent: $parent
  });

  return {
    el: $el,
    ...createVisibilityMixin($el)
  };
}
