// @ts-check
/** Scene progress view - how far scene detection is, at the bottom of the video, with a stop */
import { createElement } from '../../../../lib';
import { LABEL } from '../../../../config/constants';
import { icon } from '../../../../ui';

/** @param {HTMLElement} $parent - the video container */
export function createSceneProgress($parent) {
  /** @type {{ onCancel?: () => void }} */
  let handlers = {};

  const $el = createElement('div', {
    className: 'video-scene-progress',
    html: `
      <span class="video-scene-progress__label">${LABEL.SCENE_DETECTION_RUNNING}</span>
      <progress class="progress progress--sm" max="1" value="0" data-ref="bar"></progress>
      <span class="video-scene-progress__value" data-ref="value">0%</span>
      <button type="button" class="button button--ghost button--icon button--sm" data-ref="cancel"
        aria-label="${LABEL.SCENE_DETECTION_CANCEL}" data-tooltip="${LABEL.SCENE_DETECTION_CANCEL}">
        ${icon('x-lg')}
      </button>
    `,
    attributes: { role: 'status' },
    parent: $parent
  });
  $el.hidden = true;

  const $bar = /** @type {HTMLProgressElement} */ ($el.querySelector('[data-ref="bar"]'));
  const $value = /** @type {HTMLElement} */ ($el.querySelector('[data-ref="value"]'));
  /** @type {HTMLButtonElement} */ ($el.querySelector('[data-ref="cancel"]')).addEventListener(
    'click',
    () => handlers.onCancel?.()
  );

  return {
    el: $el,

    /** @param {{ onCancel?: () => void }} newHandlers */
    bind(newHandlers) {
      handlers = newHandlers;
    },

    /** @param {number | null} progress - 0 to 1, or null when no detection runs */
    setProgress(progress) {
      $el.hidden = progress === null;
      if (progress === null) return;

      $bar.value = progress;
      $value.textContent = `${Math.round(progress * 100)}%`;
    }
  };
}
