import { View } from '../../../lib';

/** DOM container for zones */
/** Px at the top and bottom of a row where a dropped clip makes a new row there */
const ROW_EDGE = 12;

export default class ZoneListView extends View {
  #$container = null;
  #$wrapper = null;
  #$group = null;
  #posX = 0;

  constructor($parent) {
    super($parent);
    this.mount();
  }

  template() {
    return '<div class="zone-container"><div class="zones-wrapper"></div><div class="zone-spacer"></div></div>';
  }

  render() {
    const wrapper = document.createElement('div');
    wrapper.innerHTML = this.template();
    this.$node = wrapper.firstElementChild;
    this.#$container = this.$node;
    this.#$wrapper = this.$node.querySelector('.zones-wrapper');
    this.$parent.appendChild(this.$node);
  }

  /** Create zone group */
  createGroup(id) {
    this.#$group = document.createElement('div');
    this.#$group.id = id;
    this.#$group.className = 'zones';
    this.#$group.setAttribute('data-zone-group', id);

    this.#$wrapper.appendChild(this.#$group);

    return this.#$group;
  }

  /** Get current group element */
  getGroup() {
    return this.#$group;
  }

  /** Get group by id */
  getGroupById(id) {
    if (id === null) {
      return null;
    }

    return this.#$container.querySelector(`[id="${id}"]`);
  }

  /** Update container width */
  setWidth(width) {
    this.#$container.style.width = `${width}px`;
  }

  /** Update container height based on groups */
  updateHeight() {
    const groups = this.getGroups();

    this.#$container.style.removeProperty('height');
    this.#$container.style.removeProperty('overflow');

    return groups.length;
  }

  /** Apply transform for scrolling */
  setTransform(posX) {
    this.#$wrapper.style.transform = `translate3d(${-posX}px, 0, 0)`;
    this.#posX = posX;
  }

  /** Get current position */
  getPosX() {
    return this.#posX;
  }

  /** Clear all children */
  clear() {
    while (this.#$wrapper.firstChild) {
      this.#$wrapper.removeChild(this.#$wrapper.firstChild);
    }

    this.#$group = null;
  }

  /** Remove zone element from DOM */
  removeZone($root) {
    const $group = $root?.parentNode;

    if ($group) {
      $group.removeChild($root);

      if ($group.childNodes.length === 0) {
        $group.remove();
        this.#$group = null;
      }
    }
  }

  /**
   * Get all group elements
   * @returns {Array<HTMLElement>}
   */
  getGroups() {
    return Array.from(this.#$wrapper.querySelectorAll('.zones'));
  }

  /**
   * The row under a Y position, or where a new row would go: above the first row, between two
   * rows, below the last, or on the top or bottom edge of a row (rows sit close together, so
   * their edges stand for the gaps)
   * @param {number} clientY - Mouse Y position
   * @returns {{group: HTMLElement|null, isNewRow: boolean, insertBefore: HTMLElement|null}}
   */
  getGroupAtY(clientY) {
    const groups = this.getGroups();
    const newRow = (/** @type {HTMLElement | null} */ insertBefore) => ({
      group: null,
      isNewRow: true,
      insertBefore
    });

    for (let i = 0; i < groups.length; i++) {
      const rect = groups[i].getBoundingClientRect();

      if (clientY < rect.top + ROW_EDGE) {
        return newRow(groups[i]);
      }

      if (clientY <= rect.bottom - ROW_EDGE) {
        return { group: groups[i], isNewRow: false, insertBefore: null };
      }

      if (clientY <= rect.bottom) {
        return newRow(groups[i + 1] ?? null);
      }
    }

    return newRow(null);
  }

  /**
   * Create new group at specific position
   * @param {string} id - Group ID
   * @param {HTMLElement|null} insertBefore - Insert before this element
   * @returns {HTMLElement}
   */
  createGroupAt(id, insertBefore = null) {
    const $group = document.createElement('div');
    $group.id = id;
    $group.className = 'zones';
    $group.setAttribute('data-zone-group', id);

    if (insertBefore) {
      this.#$wrapper.insertBefore($group, insertBefore);
    } else {
      this.#$wrapper.appendChild($group);
    }

    this.#$group = $group;

    return $group;
  }
}
