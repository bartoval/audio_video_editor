// @ts-check
/** New project view - its name, and what it is for: music, production or video editing */
import { createElement } from '../../../lib';
import { LABEL } from '../../../config/constants';
import { icon } from '../../../ui';

/** @typedef {import('../../../services/api').ProjectKind} ProjectKind */

const KINDS = [
  {
    id: 'music',
    icon: 'music-note-list',
    label: LABEL.PROJECT_KIND_MUSIC,
    hint: LABEL.PROJECT_KIND_MUSIC_HINT
  },
  {
    id: 'production',
    icon: 'sliders',
    label: LABEL.PROJECT_KIND_PRODUCTION,
    hint: LABEL.PROJECT_KIND_PRODUCTION_HINT
  },
  {
    id: 'video',
    icon: 'camera-video',
    label: LABEL.PROJECT_KIND_VIDEO,
    hint: LABEL.PROJECT_KIND_VIDEO_HINT
  }
];

/**
 * @param {{ onChange: () => void, onSubmit: () => void }} callbacks - onChange: the kind was
 *   chosen; onSubmit: Enter in the name
 */
export function createNewProjectView({ onChange, onSubmit }) {
  const el = /** @type {HTMLFormElement} */ (
    createElement('form', {
      className: 'new-project',
      html: `
        <div class="field">
          <input type="text" class="input" data-ref="title" autocomplete="off"
            placeholder="${LABEL.UNTITLED}" aria-label="${LABEL.PROJECT_NAME}">
        </div>
        <fieldset class="new-project__kinds">
          <legend class="new-project__legend">${LABEL.PROJECT_KIND}</legend>
          ${KINDS.map(
            kind => `
              <label class="project-kind">
                <input type="radio" name="kind" value="${kind.id}" class="visually-hidden">
                <span class="project-kind__icon">${icon(kind.icon, { size: 'xl' })}</span>
                <span class="project-kind__title">${kind.label}</span>
                <span class="project-kind__hint">${kind.hint}</span>
              </label>`
          ).join('')}
        </fieldset>
      `
    })
  );
  const $title = /** @type {HTMLInputElement} */ (el.querySelector('[data-ref="title"]'));

  el.addEventListener('change', onChange);
  el.addEventListener('submit', event => {
    event.preventDefault();
    onSubmit();
  });

  return {
    el,

    /** @returns {{ title: string, kind: ProjectKind | null }} */
    getValue() {
      const checked = /** @type {HTMLInputElement | null} */ (
        el.querySelector('input[name="kind"]:checked')
      );

      return {
        title: $title.value.trim(),
        kind: /** @type {ProjectKind | null} */ (checked?.value ?? null)
      };
    },

    focus() {
      $title.focus();
    }
  };
}
