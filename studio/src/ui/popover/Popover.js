// @ts-check
import { placeBeside } from './place';

/**
 * @typedef {Object} PopoverOptions
 * @property {HTMLButtonElement} anchor - the button that opens and closes it
 * @property {import('./place').Placement} [placement] - side of the anchor it prefers
 * @property {string} [label] - accessible name
 * @property {'dialog' | 'menu'} [role] - a box of details, or a menu of actions
 * @property {string} [className]
 * @property {boolean} [hover] - also opens while the pointer rests on the anchor, as status bar
 *   details do: it stays while the pointer is on the anchor or on the box, and a click or focus
 *   inside keeps it open. Touch and keyboard open it with a click, as without hover.
 * @property {() => void} [onOpen] - after it opens: fill it with fresh content here
 * @property {() => void} [onClose] - after it closes, however: the anchor, Esc, a click outside
 *
 * @typedef {Object} Popover
 * @property {HTMLElement} el - the content goes here
 * @property {() => void} open
 * @property {() => void} close
 * @property {() => boolean} isOpen
 * @property {() => void} position - after the content changed size
 * @property {() => void} destroy
 */

let count = 0;

/** The pointer rests this long on the anchor before it opens */
const HOVER_OPEN_MS = 300;
/** Time to cross the gap between the anchor and the box before it closes */
const HOVER_CLOSE_MS = 250;

/**
 * A box of details and actions next to a button, on the native Popover API: the browser puts it
 * in the top layer and closes it on Esc and on a click outside; the button toggles it.
 * @param {PopoverOptions} options
 * @returns {Popover}
 */
export function createPopover({
  anchor,
  placement = 'top',
  label = '',
  role = 'dialog',
  className = '',
  hover = false,
  onOpen,
  onClose
}) {
  const el = document.createElement('div');
  el.id = `popover-${++count}`;
  el.className = ['popover floating surface surface--floating', className]
    .filter(Boolean)
    .join(' ');
  el.setAttribute('popover', 'auto');
  el.setAttribute('role', role);
  if (label) el.setAttribute('aria-label', label);
  document.body.append(el);

  anchor.popoverTargetElement = el;
  anchor.setAttribute('aria-haspopup', role);
  anchor.setAttribute('aria-controls', el.id);
  anchor.setAttribute('aria-expanded', 'false');

  // Kept from beforetoggle, which comes at once, also when the browser closes it on its own
  let open = false;
  const isOpen = () => open;

  const position = () => {
    if (!isOpen()) return;

    const spot = placeBeside(
      anchor.getBoundingClientRect(),
      {
        width: el.offsetWidth,
        height: el.offsetHeight
      },
      { placement }
    );
    el.style.left = `${spot.left}px`;
    el.style.top = `${spot.top}px`;
    el.style.setProperty('--arrow-x', `${spot.arrow}px`);
    el.dataset.placement = spot.placement;
  };

  // Opened by hover it follows the pointer; opened by a click it stays until dismissed
  let pinned = false;
  let openingOnHover = false;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let hoverTimer;

  /** @param {PointerEvent} event */
  const handlePointerEnterAnchor = event => {
    clearTimeout(hoverTimer);
    if (event.pointerType === 'touch' || open) return;

    hoverTimer = setTimeout(() => {
      openingOnHover = true;
      el.showPopover();
      openingOnHover = false;
    }, HOVER_OPEN_MS);
  };

  const handlePointerEnterBox = () => clearTimeout(hoverTimer);

  const handlePointerLeave = () => {
    clearTimeout(hoverTimer);
    if (!open || pinned) return;

    hoverTimer = setTimeout(() => el.hidePopover(), HOVER_CLOSE_MS);
  };

  const pin = () => {
    clearTimeout(hoverTimer);
    pinned = true;
  };

  /** @param {MouseEvent} event - a click on a box that follows the pointer keeps it open */
  const handleAnchorClick = event => {
    if (!open || pinned) return;

    // Cancels the anchor's own toggle, which would close it
    event.preventDefault();
    pin();
  };

  if (hover) {
    anchor.addEventListener('pointerenter', handlePointerEnterAnchor);
    anchor.addEventListener('pointerleave', handlePointerLeave);
    anchor.addEventListener('click', handleAnchorClick);
    el.addEventListener('pointerenter', handlePointerEnterBox);
    el.addEventListener('pointerleave', handlePointerLeave);
    el.addEventListener('focusin', pin);
  }

  /** @param {Event} event */
  const handleBeforeToggle = event => {
    open = /** @type {ToggleEvent} */ (event).newState === 'open';
    anchor.setAttribute('aria-expanded', String(open));
    if (open) {
      pinned = !openingOnHover;
    } else {
      clearTimeout(hoverTimer);
      pinned = false;
    }
  };

  /** @param {Event} event - after the change, once the box has its size */
  const handleToggle = event => {
    if (/** @type {ToggleEvent} */ (event).newState === 'open') {
      window.addEventListener('resize', position);
      onOpen?.();
      position();
    } else {
      window.removeEventListener('resize', position);
      onClose?.();
    }
  };

  el.addEventListener('beforetoggle', handleBeforeToggle);
  el.addEventListener('toggle', handleToggle);

  return {
    el,
    open() {
      if (!isOpen()) el.showPopover();
    },
    close() {
      if (isOpen()) el.hidePopover();
    },
    isOpen,
    position,
    destroy() {
      if (isOpen()) el.hidePopover();
      clearTimeout(hoverTimer);
      anchor.removeEventListener('pointerenter', handlePointerEnterAnchor);
      anchor.removeEventListener('pointerleave', handlePointerLeave);
      anchor.removeEventListener('click', handleAnchorClick);
      el.removeEventListener('pointerenter', handlePointerEnterBox);
      el.removeEventListener('pointerleave', handlePointerLeave);
      el.removeEventListener('focusin', pin);
      window.removeEventListener('resize', position);
      el.removeEventListener('beforetoggle', handleBeforeToggle);
      el.removeEventListener('toggle', handleToggle);
      anchor.popoverTargetElement = null;
      ['aria-haspopup', 'aria-controls', 'aria-expanded'].forEach(name =>
        anchor.removeAttribute(name)
      );
      el.remove();
    }
  };
}
