import { LABEL } from '../../../../config/constants';
import { MARGIN, SCRUBBER_LINE_OFFSET } from '../../../../config/ui';
import { applyTransform3d, getTimeFromPosX, View, getNavigatorX } from '../../../../lib';
import { startDrag } from '../../../../ui';

/**
 * @typedef {Object} ScrubberCallbacks
 * @property {HTMLElement} lineArea - the playhead and cursor lines run down its height
 * @property {(time: number) => void} [onMove] - the playhead moved to a time
 * @property {() => void} [onDragStart]
 * @property {(time: number) => void} [onDragEnd] - where the drag left the playhead
 * @property {(posX: number, visibleRange: { start: number, end: number }) => number} [snap] -
 *   where a dragged position lands (px), given the visible times
 */

/** Scrubber indicator with drag functionality */
export default class ScrubberView extends View {
  #$scrubberContainer = null;
  #$button = null;
  #$line = null;
  #$cursorContainer = null;
  #$cursorLine = null;
  #posX = 0;
  #isScrolling = false;
  /** @type {(() => void) | null} */
  #cancelDrag = null;
  /** @type {MouseEvent | null} */
  #lastPointer = null;
  #validLeft = null;
  #validRight = null;
  #rulerView = null;
  #$lineArea = null;
  #onMove = null;
  #onDragStart = null;
  #onDragEnd = null;
  #snap = null;

  /**
   * @param {HTMLElement} $parent
   * @param {import('./RulerView').default} rulerView
   * @param {ScrubberCallbacks} callbacks
   */
  constructor($parent, rulerView, callbacks) {
    super($parent);
    this.#rulerView = rulerView;
    this.#$lineArea = callbacks.lineArea;
    this.#onMove = callbacks.onMove || (() => {});
    this.#onDragStart = callbacks.onDragStart || (() => {});
    this.#onDragEnd = callbacks.onDragEnd || (() => {});
    this.#snap = callbacks.snap || (posX => posX);

    this.mount();
  }

  render() {
    this.$node = document.createElement('div');
    this.$node.className = 'progress-bar-container';

    this.#$scrubberContainer = document.createElement('div');
    this.#$scrubberContainer.className = 'scrubber-container';

    this.#$button = document.createElement('div');
    this.#$button.className = 'grab scrubber-button';
    this.#$button.dataset.testid = 'scrubber-handle';
    this.#$button.setAttribute('role', 'slider');
    this.#$button.setAttribute('aria-label', LABEL.TIMELINE_SCRUBBER);
    this.#$button.setAttribute('aria-valuemin', '0');
    this.#$button.setAttribute('tabindex', '0');

    // Only the button drags: the line lets clicks through to what is under it (fade handles, clip edges)
    this.#$line = document.createElement('div');
    this.#$line.className = 'line';

    this.#$cursorContainer = document.createElement('div');
    this.#$cursorContainer.className = 'cursor-container';

    this.#$cursorLine = document.createElement('div');
    this.#$cursorLine.className = 'cursor-line-bar';

    this.#$scrubberContainer.appendChild(this.#$button);
    this.#$scrubberContainer.appendChild(this.#$line);
    this.#$cursorContainer.appendChild(this.#$cursorLine);
    this.$node.appendChild(this.#$scrubberContainer);
    this.$node.appendChild(this.#$cursorContainer);
    this.$parent.appendChild(this.$node);
  }

  onMount() {
    this.#$button.addEventListener('contextmenu', this.#handleContextMenu);
    this.#$button.addEventListener('pointerdown', this.#handlePointerDown);
  }

  init() {
    const range = this.#rulerView.getRange();
    this.#validLeft = range.left;
    this.#validRight = range.right;
    this.#redraw();
    this.#moveTo(0);

    // The cursor line follows the pointer over the timeline it is drawn in
    this.$parent.addEventListener('mouseenter', this.#handleCursorEnter);
    this.$parent.addEventListener('mouseleave', this.#handleCursorLeave);
    this.$parent.addEventListener('mousemove', this.#handleCursorMove);
  }

  zoom() {
    this.#redraw();
    const range = this.#rulerView.getRange();
    this.#validLeft = range.left;
    this.#validRight = range.right;
  }

  resize() {
    this.#redraw();
  }

  getPosX() {
    return this.#posX;
  }

  getAbsolutePosX() {
    return parseFloat(this.#posX + this.#rulerView.getPosX());
  }

  /**
   * Where the playhead is in the view, px from its left: its place on screen, or the middle of
   * the view when it is out of sight (the view was moved away from it)
   */
  getPlace() {
    const width = this.#rulerView.getWidth();
    // To the pixel, as it is drawn: at the view's edge it is in sight, whatever the rounding
    const drawnAt = Math.round(this.#posX);

    return drawnAt >= 0 && drawnAt <= width ? Math.min(Math.max(this.#posX, 0), width) : width / 2;
  }

  moveTo(posX, moveRuler = true) {
    // The playhead keeps its place on screen, so a seek is seen where it lands
    if (moveRuler) {
      this.#rulerView.moveTo(posX - (this.getPlace() - this.#validLeft));
    }

    this.#moveTo(posX);

    return true;
  }

  /** The playhead moved by preciseFrame pixels: past the viewport the ruler turns a page */
  updateFrame(preciseFrame) {
    const viewportWidth = this.#rulerView.getWidth();
    const newPosX = this.#posX + preciseFrame;

    if (newPosX > viewportWidth) {
      this.#rulerView.updateFrame(viewportWidth);
      this.#posX = newPosX - viewportWidth;
    } else {
      this.#posX = newPosX;
    }

    applyTransform3d(this.#$scrubberContainer, this.#posX, 0, 0);

    return true;
  }

  #getPositionFromEvent(event) {
    let posRel = getNavigatorX(event, this.$parent);
    const leftPosX = this.#rulerView.getPosX();
    const maxWidth = this.#rulerView.getWidth();

    posRel = posRel <= 0 ? 0 : posRel;
    posRel = posRel >= maxWidth ? maxWidth : posRel;

    const posX = posRel + leftPosX;

    return { posRel, posX, leftPosX, maxWidth };
  }

  #handleContextMenu = event => {
    event.preventDefault();

    return false;
  };

  #handlePointerDown = event => {
    event.preventDefault();
    event.stopPropagation();
    this.#onDragStart();

    this.#lastPointer = event;

    if (event.target === this.#$line) {
      this.#handleMouseMove(event);
    }

    this.#cancelDrag = startDrag(event, {
      onMove: this.#handleMouseMove,
      // Interrupted drags (blur, cancel) end at the last known position
      onEnd: ({ event: upEvent }) => this.#handleMouseUp(upEvent || this.#lastPointer)
    });
  };

  #handleMouseMove = event => {
    this.#lastPointer = event;

    // While dragging, compatibility mousemove events are off: keep the hover cursor in step
    this.#handleCursorMove(event);
    const { posRel, posX, leftPosX, maxWidth } = this.#getPositionFromEvent(event);

    const snappedPosX = this.#snap(posX, {
      start: getTimeFromPosX(leftPosX),
      end: getTimeFromPosX(leftPosX + maxWidth)
    });

    if (this.#isScrolling === false && posRel % maxWidth === 0) {
      this.#isScrolling = true;
      this.#posX = snappedPosX - this.#rulerView.getPosX();
      this.#scrollTo(snappedPosX);
    } else {
      if (this.#posX % maxWidth !== 0) {
        this.#isScrolling = false;
      }

      this.#moveTo(snappedPosX);
    }
  };

  #handleMouseUp = event => {
    this.#cancelDrag = null;

    const { posX } = this.#getPositionFromEvent(event);
    this.#isScrolling = false;
    this.#onDragEnd(getTimeFromPosX(posX));
  };

  #scrollTo(posX) {
    const width = this.#rulerView.getWidth();

    const scroll = () => {
      if (
        this.#isScrolling === true &&
        posX > 0 &&
        posX < this.#validRight + this.#validLeft &&
        Math.round(this.#posX) % width === 0
      ) {
        window.requestAnimationFrame(scroll);

        if (Math.round(this.#posX) - width === 0) {
          this.#rulerView.updateFrame(3);
          posX = this.#rulerView.getPosX() + width;
        } else {
          this.#rulerView.updateFrame(-3);
          posX = this.#rulerView.getPosX();
        }

        this.#posX = posX - this.#rulerView.getPosX();
        this.#onMove(getTimeFromPosX(posX));
      }

      this.#moveTo(posX);
    };

    window.requestAnimationFrame(scroll);
  }

  #redraw() {
    const maxWidth = this.#rulerView.getMaxWidth();
    this.$node.setAttribute('max', maxWidth);
    this.$node.style.width = maxWidth + MARGIN + 'px';
    const lineHeight = this.#$lineArea.offsetHeight - SCRUBBER_LINE_OFFSET + 'px';
    this.#$line.style.height = lineHeight;
    this.#$cursorLine.style.height = lineHeight;
  }

  #moveTo(posX) {
    posX = posX - this.#rulerView.getPosX();
    const max = this.$node.getAttribute('max');
    posX = max < posX ? max : posX;

    applyTransform3d(this.#$scrubberContainer, posX, 0, 0);

    this.#posX = parseFloat(posX);

    return true;
  }

  #handleCursorEnter = () => {
    this.#$cursorContainer.classList.add('visible');
  };

  #handleCursorLeave = () => {
    this.#$cursorContainer.classList.remove('visible');
  };

  #handleCursorMove = event => {
    const mouseX = getNavigatorX(event, this.$parent);
    const rulerPosX = this.#rulerView.getPosX();
    const absolutePosX = mouseX + rulerPosX;

    if (absolutePosX < 0) {
      return;
    }

    applyTransform3d(this.#$cursorContainer, mouseX, 0, 0);
  };

  onDestroy() {
    this.#$button?.removeEventListener('contextmenu', this.#handleContextMenu);
    this.#$button?.removeEventListener('pointerdown', this.#handlePointerDown);

    this.$parent.removeEventListener('mouseenter', this.#handleCursorEnter);
    this.$parent.removeEventListener('mouseleave', this.#handleCursorLeave);
    this.$parent.removeEventListener('mousemove', this.#handleCursorMove);

    this.#cancelDrag?.();

    super.onDestroy();
  }
}
