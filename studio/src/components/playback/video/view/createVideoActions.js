/** Video actions factory - one "more" button over the video that opens a menu */
import { createElement, createVisibilityMixin } from '../../../../lib';
import { LABEL } from '../../../../config/constants';
import { CSS_CLASS } from '../../../../config/ui';
import { createMenu, icon } from '../../../../ui';

/** While scenes are being detected the menu offers to stop instead of starting */
const menuItems = (/** @type {boolean} */ detecting) => [
  { id: 'change', label: LABEL.CHANGE_VIDEO, icon: 'upload' },
  detecting
    ? { id: 'sceneCancel', label: LABEL.SCENE_DETECTION_CANCEL, icon: 'x-lg' }
    : { id: 'sceneDetect', label: LABEL.SCENE_DETECTION, icon: 'stars' },
  { type: 'divider' },
  { id: 'delete', label: LABEL.DELETE_VIDEO, icon: 'trash', danger: true }
];

export function createVideoActions($parent) {
  let handlers = {};
  let detecting = false;

  // A single solid button keeps the frame readable; destructive actions live in the menu
  const $el = createElement('div', {
    className: `${CSS_CLASS.VIDEO_ACTIONS} ${CSS_CLASS.HIDE}`,
    html: `
      <button class="button button--icon video-menu-btn" data-tooltip="${LABEL.VIDEO_OPTIONS}" aria-label="${LABEL.VIDEO_OPTIONS}">
        ${icon('three-dots')}
      </button>
    `,
    parent: $parent
  });

  const $btn = $el.querySelector('.video-menu-btn');

  const actions = {
    change: () => handlers.onChange?.(),
    sceneDetect: () => handlers.onSceneDetect?.(),
    sceneCancel: () => handlers.onSceneCancel?.(),
    delete: () => handlers.onDelete?.()
  };

  // The button opens its menu; the video behind it is not clicked
  $btn.addEventListener('click', event => event.stopPropagation());
  createMenu({
    anchor: $btn,
    label: LABEL.VIDEO_OPTIONS,
    items: () => menuItems(detecting),
    onSelect: id => actions[id]?.()
  });

  return {
    el: $el,
    bind(newHandlers) {
      handlers = newHandlers;
    },
    /** @param {boolean} isDetecting */
    setSceneDetecting(isDetecting) {
      detecting = isDetecting;
    },
    ...createVisibilityMixin($el)
  };
}
