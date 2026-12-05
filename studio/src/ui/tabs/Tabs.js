// @ts-check

/**
 * @typedef {Object} TabItem
 * @property {string} id
 * @property {string} label
 * @property {boolean} [disabled]
 * @property {string} [badge] - small pill after the label, e.g. 'Soon'
 * @property {string} [tooltip] - what the tab is, shown on hover
 */

/**
 * @typedef {Object} TabsOptions
 * @property {TabItem[]} tabs
 * @property {string} [active] - id of the selected tab (default: the first)
 * @property {string} [label] - accessible name of the tab list
 * @property {string} [className] - extra classes for the tab list
 * @property {(id: string) => void} [onSelect] - the user picked a tab (click or keyboard)
 */

const NAV_KEYS = ['ArrowLeft', 'ArrowRight', 'Home', 'End'];

/**
 * Tab list (WAI-ARIA tabs pattern): click or arrow keys select, Home/End jump to the ends,
 * only the selected tab is in the Tab order. It owns the tabs, not the panels.
 * An indicator slides under the selected tab, so a switch reads as a move.
 * @param {TabsOptions} options
 */
export function createTabs({ tabs, active = tabs[0]?.id, label = '', className = '', onSelect }) {
  const $el = document.createElement('div');
  $el.className = ['tabs', className].filter(Boolean).join(' ');
  $el.setAttribute('role', 'tablist');

  if (label) {
    $el.setAttribute('aria-label', label);
  }

  const $indicator = document.createElement('span');
  $indicator.className = 'tabs__indicator';
  $indicator.setAttribute('aria-hidden', 'true');
  $el.append($indicator);

  for (const tab of tabs) {
    const $tab = document.createElement('button');
    $tab.type = 'button';
    $tab.className = 'tabs__tab';
    $tab.setAttribute('role', 'tab');
    $tab.dataset.tab = tab.id;
    $tab.disabled = Boolean(tab.disabled);
    $tab.append(tab.label);

    if (tab.tooltip) {
      $tab.dataset.tooltip = tab.tooltip;
    }

    if (tab.badge) {
      const $badge = document.createElement('span');
      $badge.className = 'tabs__badge';
      $badge.textContent = tab.badge;
      $tab.append($badge);
    }

    $el.append($tab);
  }

  /** @type {HTMLButtonElement[]} */
  const $tabs = Array.from($el.querySelectorAll('.tabs__tab'));
  let current = active;

  /** Put the indicator under the selected tab (it animates once the first spot is set) */
  const place = () => {
    const $active = $tabs.find($tab => $tab.dataset.tab === current);

    if (!$active || !$active.offsetWidth) {
      return;
    }

    $indicator.style.width = `${$active.offsetWidth}px`;
    $indicator.style.transform = `translateX(${$active.offsetLeft}px)`;

    if (!$el.classList.contains('tabs--ready')) {
      requestAnimationFrame(() => $el.classList.add('tabs--ready'));
    }
  };

  /** @param {string} id */
  const select = id => {
    current = id;

    for (const $tab of $tabs) {
      const isActive = $tab.dataset.tab === id;
      $tab.setAttribute('aria-selected', String(isActive));
      $tab.tabIndex = isActive ? 0 : -1;
    }

    place();
  };

  // Sizes are known only once the list is laid out, and change with the panel
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(place);
  observer?.observe($el);

  /** @param {HTMLButtonElement} $tab */
  const pick = $tab => {
    const id = /** @type {string} */ ($tab.dataset.tab);
    select(id);
    onSelect?.(id);
  };

  /** @param {MouseEvent} event */
  const handleClick = event => {
    const $tab = /** @type {HTMLElement} */ (event.target).closest('.tabs__tab');

    if ($tab instanceof HTMLButtonElement && !$tab.disabled) {
      pick($tab);
    }
  };

  /** @param {KeyboardEvent} event */
  const handleKeydown = event => {
    if (!NAV_KEYS.includes(event.key)) {
      return;
    }

    const enabled = $tabs.filter($tab => !$tab.disabled);
    const index = enabled.findIndex($tab => $tab.dataset.tab === current);
    const last = enabled.length - 1;
    const next = {
      ArrowLeft: index <= 0 ? last : index - 1,
      ArrowRight: index >= last ? 0 : index + 1,
      Home: 0,
      End: last
    }[event.key];

    event.preventDefault();
    enabled[next].focus();
    pick(enabled[next]);
  };

  $el.addEventListener('click', handleClick);
  $el.addEventListener('keydown', handleKeydown);
  select(current);

  /**
   * Show a ring filling with a tab's progress, e.g. work running in a hidden panel
   * @param {string} id
   * @param {number | null} progress - 0 to 1, or null to remove the ring
   */
  const setProgress = (id, progress) => {
    const $tab = $tabs.find($item => $item.dataset.tab === id);

    if (!$tab) {
      return;
    }

    let $ring = /** @type {HTMLElement | null} */ ($tab.querySelector('.tabs__progress'));

    if (progress === null) {
      $ring?.remove();
      return;
    }

    if (!$ring) {
      $ring = document.createElement('span');
      $ring.className = 'tabs__progress';
      $tab.append($ring);
    }

    const percent = Math.round(progress * 100);
    $ring.style.setProperty('--tabs-progress', `${percent}%`);
    // The ring is visual: its value is read with the tab's name
    $ring.innerHTML = `<span class="visually-hidden">${percent}%</span>`;
  };

  /**
   * Let a tab be picked or not, e.g. nothing to show in it yet
   * @param {string} id
   * @param {boolean} disabled
   */
  const setDisabled = (id, disabled) => {
    const $tab = $tabs.find($item => $item.dataset.tab === id);

    if ($tab) {
      $tab.disabled = disabled;
    }
  };

  return {
    el: $el,
    select,
    setProgress,
    setDisabled,
    getActive: () => current,
    destroy() {
      observer?.disconnect();
      $el.removeEventListener('click', handleClick);
      $el.removeEventListener('keydown', handleKeydown);
      $el.remove();
    }
  };
}
