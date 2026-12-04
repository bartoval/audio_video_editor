// @ts-check

import { EVENT, LABEL } from '../../config/constants';
import * as EventService from '../../services/EventService';
import * as JobTrackerService from '../../services/JobTrackerService';
import { createTabs } from '../../ui';

/**
 * @typedef {'library' | 'inspector' | 'assistant'} SidePanelTab
 */

const TABS = /** @type {const} */ ([
  { id: 'library', label: LABEL.TAB_LIBRARY },
  { id: 'inspector', label: LABEL.TAB_INSPECTOR },
  { id: 'assistant', label: LABEL.TAB_ASSISTANT, disabled: true, badge: LABEL.SOON }
]);

/**
 * SidePanel - tabbed panel to the right of the video: Library | Inspector | Assistant.
 *
 * It owns only the tabs and which pane is visible; the panes keep their own presenters.
 * Choosing a tab emits SIDE_PANEL_TAB (the Inspector opens or closes itself);
 * INSPECTOR_VISIBILITY keeps the tab in sync when the Inspector is toggled elsewhere
 * (shortcut I, clip toolbar). Stems being separated fill a ring on the Library tab, seen
 * while the Inspector covers the library items that show them.
 */
export default class SidePanel {
  /** @type {HTMLElement} */
  #$root;
  /** @type {ReturnType<typeof createTabs>} */
  #tabs;
  /** @type {Map<string, HTMLElement>} */
  #panes = new Map();
  /** @type {SidePanelTab} */
  #active = 'library';
  /** @type {(() => void) | null} */
  #unsubscribe = null;
  /** @type {(() => void) | null} */
  #unsubscribeJobs = null;

  /**
   * @param {HTMLElement} $root - the aside that holds the library (.studio-library)
   */
  constructor($root) {
    this.#$root = $root;
    this.#$root.classList.add('side-panel');
    this.#tabs = createTabs({
      tabs: [...TABS],
      active: this.#active,
      label: LABEL.SIDE_PANEL,
      className: 'side-panel__tabs',
      onSelect: id => {
        const tab = /** @type {SidePanelTab} */ (id);
        this.select(tab);
        EventService.emitLocal(EVENT.SIDE_PANEL_TAB, { tab });
      }
    });
    this.#$root.prepend(this.#tabs.el);

    const $library = /** @type {HTMLElement} */ ($root.querySelector('.library'));
    $library.classList.add('side-panel__pane', 'side-panel__pane--library');
    this.#panes.set('library', $library);

    const $inspector = document.createElement('div');
    $inspector.className = 'side-panel__pane side-panel__pane--inspector';
    $inspector.setAttribute('role', 'tabpanel');
    $inspector.hidden = true;
    $root.appendChild($inspector);
    this.#panes.set('inspector', $inspector);

    this.#unsubscribe = EventService.on(EVENT.INSPECTOR_VISIBILITY, ({ isOpen }) => {
      this.select(isOpen ? 'inspector' : 'library');
    });
    this.#unsubscribeJobs = JobTrackerService.subscribe(jobs => this.#showStemsProgress(jobs));
  }

  /**
   * The pane of a tab, for the component that fills it
   * @param {'library' | 'inspector'} tab
   * @returns {HTMLElement}
   */
  getPane(tab) {
    return /** @type {HTMLElement} */ (this.#panes.get(tab));
  }

  /**
   * One ring for every separation running: their mean progress
   * @param {import('../../services/JobTrackerService').TrackedJob[]} jobs
   */
  #showStemsProgress(jobs) {
    const stems = jobs.filter(job => job.type === 'stems');
    const progress = stems.length
      ? stems.reduce((sum, job) => sum + job.progress, 0) / stems.length
      : null;
    this.#tabs.setProgress('library', progress);
  }

  /**
   * Show a pane. Does not emit: use it to reflect state decided elsewhere.
   * @param {SidePanelTab} tab
   */
  select(tab) {
    if (!this.#panes.has(tab)) {
      return;
    }

    this.#active = tab;
    this.#panes.forEach(($pane, id) => {
      $pane.hidden = id !== tab;
    });
    this.#tabs.select(tab);
  }

  /** @returns {SidePanelTab} */
  getActive() {
    return this.#active;
  }

  destroy() {
    this.#unsubscribe?.();
    this.#unsubscribeJobs?.();
    this.#tabs.destroy();
  }
}
