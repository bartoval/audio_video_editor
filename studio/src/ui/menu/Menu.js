// @ts-check
import { createPopover } from '../popover/Popover';
import { icon } from '../icon/Icon';

/**
 * @typedef {Object} MenuAction
 * @property {string} id
 * @property {string} label
 * @property {string} [icon]
 * @property {boolean} [danger] - destructive: red on hover
 * @property {boolean} [disabled]
 * @property {string} [tooltip] - why a disabled action is off
 *
 * @typedef {MenuAction | { type: 'divider' }} MenuItem
 *
 * @typedef {Object} MenuOptions
 * @property {HTMLButtonElement} anchor - the button that opens and closes it
 * @property {string} label - accessible name
 * @property {() => MenuItem[]} items - read each time it opens, so they follow the state
 * @property {(id: string) => void} onSelect - an action chosen; the menu closes first
 *
 * @typedef {Object} Menu
 * @property {HTMLElement} el
 * @property {() => void} open
 * @property {() => void} close
 * @property {() => boolean} isOpen
 * @property {() => void} destroy
 */

/**
 * A menu of actions under a button, on a popover: Esc and a click outside close it, the arrow
 * keys, Home and End move between its actions.
 * @param {MenuOptions} options
 * @returns {Menu}
 */
export function createMenu({ anchor, label, items, onSelect }) {
  const popover = createPopover({
    anchor,
    label,
    role: 'menu',
    placement: 'bottom',
    className: 'menu',
    onOpen: () => {
      fill();
      actions()[0]?.focus();
    }
  });
  const { el } = popover;

  const actions = () =>
    /** @type {HTMLButtonElement[]} */ ([
      ...el.querySelectorAll('[role="menuitem"]:not(:disabled)')
    ]);

  const fill = () => {
    el.replaceChildren(
      ...items().map(item => {
        if ('type' in item) {
          const $divider = document.createElement('div');
          $divider.className = 'menu__divider';
          $divider.setAttribute('role', 'separator');
          return $divider;
        }

        const $item = document.createElement('button');
        $item.type = 'button';
        $item.className = ['menu__item', item.danger && 'menu__item--danger']
          .filter(Boolean)
          .join(' ');
        $item.setAttribute('role', 'menuitem');
        $item.dataset.id = item.id;
        $item.disabled = Boolean(item.disabled);
        if (item.tooltip) $item.dataset.tooltip = item.tooltip;
        $item.innerHTML = item.icon ? icon(item.icon) : '';
        const $label = document.createElement('span');
        $label.textContent = item.label;
        $item.append($label);
        return $item;
      })
    );
  };

  el.addEventListener('click', event => {
    const $item = /** @type {HTMLButtonElement | null} */ (
      /** @type {HTMLElement} */ (event.target).closest('[role="menuitem"]')
    );
    if (!$item || $item.disabled) return;

    popover.close();
    onSelect(/** @type {string} */ ($item.dataset.id));
  });

  el.addEventListener('keydown', event => {
    const list = actions();
    const index = list.indexOf(/** @type {HTMLButtonElement} */ (document.activeElement));
    const next = {
      ArrowDown: (index + 1) % list.length,
      ArrowUp: (index - 1 + list.length) % list.length,
      Home: 0,
      End: list.length - 1
    }[event.key];

    if (next === undefined || !list.length) return;
    event.preventDefault();
    list[next].focus();
  });

  return {
    el,
    open: popover.open,
    close: popover.close,
    isOpen: popover.isOpen,
    destroy: popover.destroy
  };
}
