// @ts-check

import { EVENT, LABEL } from '../../config/constants';
import * as EventService from '../../services/EventService';
import * as JobTrackerService from '../../services/JobTrackerService';
import { disclosureChevron } from '../../ui';

/**
 * @typedef {'library' | 'inspector'} SidePanelSection
 */

/**
 * SidePanel - the Library over the Inspector, one open at a time: the open one has the whole
 * column, the other is its head. A click on either head switches them.
 *
 * It owns only the heads; the panes keep their own presenters. A head emits SIDE_PANEL_SECTION
 * (the Inspector opens or closes itself: closing drops its draft); INSPECTOR_VISIBILITY keeps
 * the sections in step when the Inspector opens elsewhere (shortcut I, a clip selected). Stems
 * being separated fill a bar in the Library's head, seen while the Library is closed.
 */
export default class SidePanel {
  /** @type {Map<SidePanelSection, { $head: HTMLElement, $toggle: HTMLButtonElement, $pane: HTMLElement }>} */
  #sections = new Map();
  /** @type {SidePanelSection} */
  #open = 'library';
  /** @type {HTMLProgressElement} */
  #$stems;
  /** @type {(() => void) | null} */
  #unsubscribe = null;
  /** @type {(() => void) | null} */
  #unsubscribeJobs = null;

  /**
   * @param {HTMLElement} $root - the aside that holds the library (.studio-library)
   */
  constructor($root) {
    $root.classList.add('side-panel');

    const $library = /** @type {HTMLElement} */ ($root.querySelector('.library'));
    const $libraryHead = this.#addSection('library', LABEL.SECTION_LIBRARY, $library);
    this.#$stems = document.createElement('progress');
    this.#$stems.className = 'progress progress--sm side-panel__progress';
    this.#$stems.max = 1;
    this.#$stems.setAttribute('aria-label', LABEL.STEMS_RUNNING);
    this.#$stems.hidden = true;
    $libraryHead.append(this.#$stems);

    const $inspector = document.createElement('div');
    $root.append($inspector);
    this.#addSection('inspector', LABEL.SECTION_INSPECTOR, $inspector);

    this.select('library');

    this.#unsubscribe = EventService.on(EVENT.INSPECTOR_VISIBILITY, ({ isOpen }) => {
      this.select(isOpen ? 'inspector' : 'library');
    });
    this.#unsubscribeJobs = JobTrackerService.subscribe(jobs => this.#showStemsProgress(jobs));
  }

  /**
   * A section: its head (a heading holding the button that switches to it) before its pane
   * @param {SidePanelSection} id
   * @param {string} title
   * @param {HTMLElement} $pane
   * @returns {HTMLElement} the head
   */
  #addSection(id, title, $pane) {
    const $head = document.createElement('h2');
    $head.className = 'side-panel__head';
    $head.innerHTML = `
      <button type="button" class="side-panel__toggle disclosure" aria-controls="side-panel-${id}">
        ${disclosureChevron()}
        <span>${title}</span>
      </button>
    `;
    $pane.id = `side-panel-${id}`;
    $pane.classList.add('side-panel__pane', `side-panel__pane--${id}`);
    $pane.before($head);

    const $toggle = /** @type {HTMLButtonElement} */ ($head.querySelector('button'));
    $toggle.addEventListener('click', () => {
      const section = this.#open === 'library' ? 'inspector' : 'library';
      this.select(section);
      EventService.emitLocal(EVENT.SIDE_PANEL_SECTION, { section });
    });
    this.#sections.set(id, { $head, $toggle, $pane });
    return $head;
  }

  /**
   * The pane of a section, for the component that fills it
   * @param {SidePanelSection} section
   * @returns {HTMLElement}
   */
  getPane(section) {
    return /** @type {{ $pane: HTMLElement }} */ (this.#sections.get(section)).$pane;
  }

  /**
   * Open a section, closing the other. Does not emit: use it to reflect state decided elsewhere.
   * @param {SidePanelSection} section
   */
  select(section) {
    this.#open = section;
    this.#sections.forEach(({ $toggle, $pane }, id) => {
      $toggle.setAttribute('aria-expanded', String(id === section));
      // Closed, it is out of reach at once, and out of sight once its room is gone (CSS)
      $pane.classList.toggle('is-open', id === section);
      $pane.inert = id !== section;
    });
  }

  /**
   * One bar for every separation running: their mean progress
   * @param {import('../../services/JobTrackerService').TrackedJob[]} jobs
   */
  #showStemsProgress(jobs) {
    const stems = jobs.filter(job => job.type === 'stems');
    this.#$stems.hidden = stems.length === 0;
    // A model downloading first: busy, as its bytes are not the separation's progress
    const downloading = stems.some(job => job.download);
    this.#$stems.setAttribute(
      'aria-label',
      downloading ? LABEL.STEMS_DOWNLOADING : LABEL.STEMS_RUNNING
    );
    if (downloading) this.#$stems.removeAttribute('value');
    else
      this.#$stems.value = stems.length
        ? stems.reduce((sum, job) => sum + job.progress, 0) / stems.length
        : 0;
  }

  destroy() {
    this.#unsubscribe?.();
    this.#unsubscribeJobs?.();
    this.#sections.forEach(({ $head }) => $head.remove());
  }
}
