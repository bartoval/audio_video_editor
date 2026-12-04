// @ts-check

/** @typedef {'top' | 'bottom'} Placement */

/** The arrow stays this far from the box's sides, clear of its rounded corners */
const ARROW_INSET = 16;

/**
 * Where to put a floating box next to an anchor: on the side asked for when it fits, on the
 * other side when only that one does, centred on the anchor and kept inside the viewport.
 * @param {{ left: number, top: number, width: number, height: number }} anchor - viewport px
 * @param {{ width: number, height: number }} box
 * @param {{ placement?: Placement, gap?: number, margin?: number, viewport?: { width: number, height: number } }} [options]
 *   gap: between anchor and box, room for the box's arrow; margin: kept from the viewport edges
 * @returns {{ left: number, top: number, placement: Placement, arrow: number }} arrow: px from
 *   the box's left edge to the anchor's centre, kept off the rounded corners
 */
export function placeBeside(
  anchor,
  box,
  {
    placement = 'top',
    gap = 10,
    margin = 8,
    viewport = { width: window.innerWidth, height: window.innerHeight }
  } = {}
) {
  const above = anchor.top - gap - box.height;
  const below = anchor.top + anchor.height + gap;
  const fitsAbove = above >= margin;
  const fitsBelow = below + box.height <= viewport.height - margin;
  const side =
    placement === 'top'
      ? fitsAbove || !fitsBelow
        ? 'top'
        : 'bottom'
      : fitsBelow || !fitsAbove
        ? 'bottom'
        : 'top';
  const centred = anchor.left + anchor.width / 2 - box.width / 2;
  const left = Math.max(margin, Math.min(centred, viewport.width - margin - box.width));

  const arrow = anchor.left + anchor.width / 2 - left;

  return {
    left: Math.round(left),
    top: Math.round(Math.max(margin, side === 'top' ? above : below)),
    placement: side,
    arrow: Math.round(Math.max(ARROW_INSET, Math.min(arrow, box.width - ARROW_INSET)))
  };
}
