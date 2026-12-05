// @ts-check
import { placeBeside } from '../popover/place';

/**
 * @typedef {Object} TooltipOptions
 * @property {number} [delay] - ms the pointer rests on an element before its tooltip shows
 * @property {number} [warmFor] - ms after a tooltip hides during which the next one shows at once,
 *   as the pointer moves along a toolbar
 */

/**
 * Tooltips in our style instead of the browser's `title`: any element with `data-tooltip="text"`
 * gets one, after the pointer rests on it or at once when it gets keyboard focus; Esc, a click,
 * leaving or scrolling hide it. The text is read when it shows, so it can change at any time;
 * `data-tooltip-placement="bottom"` puts it below. New lines in the text are kept.
 * One element for the whole page, one set of listeners: details and actions belong in a popover.
 * @param {TooltipOptions} [options]
 * @returns {() => void} uninstall
 */
export function installTooltips({ delay = 400, warmFor = 500 } = {}) {
  const tip = document.createElement('div');
  tip.id = 'tooltip';
  tip.className = 'tooltip floating surface surface--floating';
  tip.setAttribute('popover', 'manual');
  tip.setAttribute('role', 'tooltip');
  document.body.append(tip);

  /** @type {HTMLElement | null} the element it shows for, or will show for */
  let owner = null;
  let showing = false;
  let hiddenAt = 0;
  /** @type {ReturnType<typeof setTimeout> | undefined} */
  let timer;

  /** @param {EventTarget | null} target */
  const tooltipTarget = target =>
    target instanceof Element
      ? /** @type {HTMLElement | null} */ (target.closest('[data-tooltip]'))
      : null;

  const show = () => {
    const text = owner?.dataset.tooltip;
    if (!owner?.isConnected || !text) return;

    tip.textContent = text;
    // A button already named by the same text needs no description
    if (owner.getAttribute('aria-label') !== text) owner.setAttribute('aria-describedby', tip.id);
    if (!showing) {
      tip.showPopover();
      showing = true;
    }

    const spot = placeBeside(
      owner.getBoundingClientRect(),
      { width: tip.offsetWidth, height: tip.offsetHeight },
      { placement: owner.dataset.tooltipPlacement === 'bottom' ? 'bottom' : 'top' }
    );
    tip.style.left = `${spot.left}px`;
    tip.style.top = `${spot.top}px`;
    tip.style.setProperty('--arrow-x', `${spot.arrow}px`);
    tip.dataset.placement = spot.placement;
  };

  const hide = () => {
    clearTimeout(timer);
    owner?.removeAttribute('aria-describedby');
    owner = null;
    if (!showing) return;

    tip.hidePopover();
    showing = false;
    hiddenAt = performance.now();
  };

  /** @param {HTMLElement} target */
  const showFor = (target, { now = false } = {}) => {
    if (target === owner) return;

    const warm = showing || performance.now() - hiddenAt < warmFor;
    hide();
    owner = target;
    // A focus can come from inside the browser's own popover steps (a menu closing gives the
    // focus back to its button), where opening another popover is refused: it opens next turn
    if (now) timer = setTimeout(show, 0);
    else if (warm) show();
    else timer = setTimeout(show, delay);
  };

  /** @param {PointerEvent} event */
  const handlePointerOver = event => {
    if (event.pointerType === 'touch') return;

    const target = tooltipTarget(event.target);
    if (target) showFor(target);
    else if (owner) hide();
  };

  /** @param {PointerEvent} event */
  const handlePointerOut = event => {
    if (owner && !owner.contains(/** @type {Node | null} */ (event.relatedTarget))) hide();
  };

  /**
   * A control's own tooltip, or else its label's: a fader beside its named label explains itself
   * when reached with Tab as its name does under the pointer
   * @param {EventTarget | null} target
   */
  const focusTooltip = target =>
    tooltipTarget(target) ??
    (target instanceof HTMLInputElement ||
    target instanceof HTMLSelectElement ||
    target instanceof HTMLTextAreaElement
      ? /** @type {HTMLElement | null} */ (
          [...(target.labels ?? [])].find($label => $label.dataset.tooltip) ?? null
        )
      : null);

  /** @param {FocusEvent} event - keyboard focus shows it at once; a focus from a click does not */
  const handleFocusIn = event => {
    const target = focusTooltip(event.target);
    if (target && event.target instanceof Element && event.target.matches(':focus-visible')) {
      showFor(target, { now: true });
    }
  };

  /** @param {KeyboardEvent} event */
  const handleKeyDown = event => {
    if (event.key === 'Escape') hide();
  };

  document.addEventListener('pointerover', handlePointerOver);
  document.addEventListener('pointerout', handlePointerOut);
  document.addEventListener('pointerdown', hide, true);
  document.addEventListener('focusin', handleFocusIn);
  document.addEventListener('focusout', hide);
  document.addEventListener('keydown', handleKeyDown, true);
  document.addEventListener('scroll', hide, true);

  return () => {
    hide();
    document.removeEventListener('pointerover', handlePointerOver);
    document.removeEventListener('pointerout', handlePointerOut);
    document.removeEventListener('pointerdown', hide, true);
    document.removeEventListener('focusin', handleFocusIn);
    document.removeEventListener('focusout', hide);
    document.removeEventListener('keydown', handleKeyDown, true);
    document.removeEventListener('scroll', hide, true);
    tip.remove();
  };
}
